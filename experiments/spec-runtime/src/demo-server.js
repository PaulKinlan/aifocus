import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "parse5";
import { createActivityBus } from "./activity-bus.js";
import { runAiCopilot } from "./ai-copilot.js";
import { DEFAULT_ARTIFACTS_DIR, getCachedArtifact, listCachedArtifacts } from "./cache.js";
import {
  DEFAULT_DEVREL_PACKETS_DIR,
  buildReviewRehearsal,
  computeFrictionDenominators,
  getFeaturePacket,
  listFeaturePackets,
  recordFrictionItem,
  runDxFrictionCheck,
  saveFeaturePacket,
} from "./devrel-packet.js";
import {
  DEFAULT_DIAGNOSTICS_LOG,
  createDiagnosticsStore,
  executeSelfHeal,
} from "./diagnostics-advisor.js";
import { BAKEOFF_PRESETS, runErgonomicsBakeOff } from "./ergonomics-lab.js";
import {
  designWebApiForHfModel,
  inspectHfModel,
  searchHfCatalog,
} from "./hf-api-studio.js";
import { DEFAULT_RUNTIME_TRANSPORTS_DIR } from "./host-primitives.js";
import {
  HOST_TRANSPORT_TEMPLATES,
  auditHostTransportSource,
  compileRuntimeTransport,
  deleteRuntimeTransportManifest,
  exportPermanentTransportModule,
  getRuntimeTransportManifest,
  listRuntimeTransportManifests,
  saveRuntimeTransportManifest,
  synthesizeHostTransport,
  verifyHostTransport,
} from "./host-synthesizer.js";
import {
  DEFAULT_IDE_DEMOS_DIR,
  IDE_DEMO_STARTERS,
  deleteIdeDemo,
  exportStandaloneIdeHtml,
  generateIdeDemo,
  getIdeDemo,
  listIdeDemos,
  saveIdeDemo,
  validateIdeDemoInput,
} from "./ide-builder.js";
import {
  DEFAULT_SAVED_IDL_DIR,
  STARTER_IDL_TEMPLATES,
  deleteSavedIdlSpec,
  draftWebIdlFromDescription,
  getSavedIdlSpec,
  listSavedIdlSpecs,
  parseWebIdlContract,
  resolveCustomIdlTransports,
  saveIdlSpec,
  synthesizeCustomIdl,
  validateIdlSpecInput,
} from "./idl-studio.js";
import { runDifferentialInterop } from "./interop-lab.js";
import { detectAvailableProviders, MODEL_CATALOG, resolveProvider } from "./llm-bridge.js";
import { computeEagerArtifactKey, discoverAndMaterializeApi } from "./pipeline.js";
import { runBoundaryAudit } from "./security-fuzzer.js";
import { crystallizeDesirePaths, generateEngineScaffolds } from "./spec-graduation.js";
import { extractCapabilitySpecs, sha256Hex } from "./spec-parser.js";
import { buildCapabilitySuite } from "./suite-builder.js";
import {
  CSS_PRIMITIVE_PRESETS,
  PLATFORM_PRIMITIVE_BLUEPRINTS,
  buildOriginTrialBundle,
  buildWorkerBridgeSnippet,
  designWebPrimitive,
  synthesizeCssPrimitiveSpec,
  synthesizeElementSpec,
  validateTargetOrigin,
  verifyWorkerExposure,
} from "./surface-synthesizer.js";
import { DEFAULT_TRACES_DIR } from "./transport-middleware.js";
import { TransportRouter } from "./transports/index.js";
import { verifyCustomIdlShim } from "./verifier.js";
import { renderWorkbenchSsrHtml } from "./workbench-ssr.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEMOS_DIR = path.join(ROOT, "demos");

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".spec": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function createDefaultRuntimeConfig() {
  const state = {
    provider: undefined,
    model: undefined,
    googleApi: undefined,
    mock: false,
    useCache: true,
  };
  return {
    get: () => ({ ...state }),
    update: (patch = {}) => {
      if (Object.prototype.hasOwnProperty.call(patch, "provider")) {
        const p = patch.provider ? String(patch.provider).trim().toLowerCase() : undefined;
        state.provider = p || undefined;
        if (state.provider && state.provider !== "mock") state.mock = false;
        if (state.provider === "mock") state.mock = true;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "model")) {
        const m = patch.model ? String(patch.model).trim() : undefined;
        state.model = m || undefined;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "googleApi")) {
        state.googleApi = patch.googleApi ? String(patch.googleApi).trim() : undefined;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "mock")) {
        state.mock = Boolean(patch.mock);
      }
      if (Object.prototype.hasOwnProperty.call(patch, "useCache")) {
        state.useCache = Boolean(patch.useCache);
      }
      return { ...state };
    },
  };
}

function readJsonBody(req, maxBytes = 8192) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function attrMap(node) {
  const out = {};
  for (const a of node.attrs || []) {
    out[String(a.name || "").toLowerCase()] = String(a.value ?? "");
  }
  return out;
}

function walkElements(node, out = []) {
  for (const child of node.childNodes || []) {
    if (child.tagName) {
      out.push(child);
      walkElements(child, out);
    }
  }
  return out;
}

function resolveSafeFile(demosDir, relPath) {
  const base = path.resolve(demosDir);
  const resolved = path.resolve(base, relPath.replace(/^\/+/, ""));
  if (!resolved.startsWith(base + path.sep) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return null;
  }
  return resolved;
}

function extractDemoSource(demosDir, pageParam, transportSchemas) {
  let relPath = String(pageParam || "/").split("?")[0].replace(/^\/+/, "");
  if (!relPath) relPath = "index.html";
  if (!path.extname(relPath)) relPath = `${relPath}.html`;
  const resolved = resolveSafeFile(demosDir, relPath);
  if (!resolved || !resolved.endsWith(".html")) return null;

  const rawHtml = fs.readFileSync(resolved, "utf8");
  const doc = parse(rawHtml, { sourceCodeLocationInfo: true });
  const elements = walkElements(doc);

  const specDeclarations = [];
  const authorScripts = [];

  for (const el of elements) {
    const tag = String(el.tagName || "").toLowerCase();
    const attrs = attrMap(el);
    const loc = el.sourceCodeLocation;
    const tagSnippet = loc && typeof loc.startOffset === "number" && typeof loc.endOffset === "number"
      ? rawHtml.slice(loc.startOffset, loc.endOffset)
      : null;

    if (tag === "script" && attrs.type?.trim().toLowerCase() === "text/spec") {
      const text = (el.childNodes || []).map((n) => n.value || "").join("").trim();
      specDeclarations.push({
        kind: "inline-script",
        mount: attrs["data-mount"] || null,
        transport: attrs["data-transport"] || null,
        format: attrs["data-format"] || "webidl",
        integrity: null,
        href: null,
        tagSnippet,
        content: text,
      });
    } else if (tag === "link") {
      const relTokens = (attrs.rel || "").toLowerCase().split(/\s+/).filter(Boolean);
      if (relTokens.includes("capability-spec") || relTokens.includes("spec")) {
        const href = (attrs.href || "").trim();
        let content = null;
        if (href.startsWith("/")) {
          const specFile = resolveSafeFile(demosDir, href);
          if (specFile) content = fs.readFileSync(specFile, "utf8");
        }
        specDeclarations.push({
          kind: relTokens.includes("capability-spec") ? "external-capability-spec" : "external-spec",
          mount: attrs["data-mount"] || null,
          transport: attrs["data-transport"] || "auto",
          format: attrs["data-format"] || "spec-doc",
          integrity: attrs.integrity || null,
          href,
          tagSnippet,
          content,
        });
      }
    } else if (tag === "script" && !attrs.src) {
      const body = (el.childNodes || []).map((n) => n.value || "").join("").trim();
      if (body) {
        authorScripts.push({
          type: attrs.type || "text/javascript",
          content: body,
        });
      }
    }
  }

  const usedTransports = new Set(specDeclarations.map((s) => s.transport).filter((t) => t && t !== "auto"));
  const relevantSchemas = usedTransports.size
    ? transportSchemas.filter((t) => usedTransports.has(t.name))
    : transportSchemas;

  return {
    page: `/${relPath}`,
    rawHtml,
    specDeclarations,
    authorScripts,
    transportSchemas: relevantSchemas,
  };
}

export function createDefaultOriginTrialConfig(initial = {}) {
  const state = {
    targetOrigin: initial.targetOrigin || null,
    targetUrl: initial.targetUrl || null,
    headerRules: Array.isArray(initial.headerRules) ? [...initial.headerRules] : [],
    overrideSnippet: typeof initial.overrideSnippet === "string" ? initial.overrideSnippet : "",
    updatedAt: initial.updatedAt || null,
  };
  return {
    get: () => ({ ...state, headerRules: [...state.headerRules] }),
    update: (patch = {}) => {
      if (Object.prototype.hasOwnProperty.call(patch, "targetOrigin")) {
        state.targetOrigin = patch.targetOrigin || null;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "targetUrl")) {
        state.targetUrl = patch.targetUrl || null;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "headerRules")) {
        state.headerRules = Array.isArray(patch.headerRules) ? [...patch.headerRules] : [];
      }
      if (Object.prototype.hasOwnProperty.call(patch, "overrideSnippet")) {
        state.overrideSnippet = typeof patch.overrideSnippet === "string" ? patch.overrideSnippet : "";
      }
      state.updatedAt = Date.now();
      return { ...state, headerRules: [...state.headerRules] };
    },
  };
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(payload, null, 2));
}

function resolveSpecFromBody(body, savedIdlDir) {
  if (!body || typeof body !== "object") {
    const err = new Error("Request body must be a JSON object");
    err.statusCode = 400;
    throw err;
  }
  const hasInline = typeof body.idl === "string" && body.idl.trim() && typeof body.mount === "string" && body.mount.trim();
  if (!hasInline && typeof body.slug === "string" && body.slug.trim()) {
    const slug = body.slug.trim();
    const saved = getSavedIdlSpec(slug, savedIdlDir);
    if (saved) return saved;
    const tpl = STARTER_IDL_TEMPLATES.find((t) => t.slug === slug);
    if (tpl) return { ...tpl };
    const err = new Error(`Saved spec or starter template '${slug}' not found`);
    err.statusCode = 404;
    throw err;
  }
  if (hasInline) {
    return {
      slug: typeof body.slug === "string" ? body.slug.trim() : "",
      title: typeof body.title === "string" ? body.title.trim() : "",
      mount: String(body.mount).trim(),
      transport: body.transport || "auto",
      idl: String(body.idl),
      notes: typeof body.notes === "string" ? body.notes : "",
      lastSynthesis: typeof body.code === "string" && body.code.trim() ? { code: body.code } : null,
    };
  }
  const err = new Error("Request requires either 'slug' or both 'idl' and 'mount'");
  err.statusCode = 400;
  throw err;
}

export function createDemoServer({
  demosDir = DEMOS_DIR,
  cacheDir = DEFAULT_ARTIFACTS_DIR,
  savedIdlDir = DEFAULT_SAVED_IDL_DIR,
  tracesDir = DEFAULT_TRACES_DIR,
  devrelPacketsDir = DEFAULT_DEVREL_PACKETS_DIR,
  diagnosticsLogPath = DEFAULT_DIAGNOSTICS_LOG,
  allowHostSynthesis = false,
  runtimeTransportsDir = DEFAULT_RUNTIME_TRANSPORTS_DIR,
  ideDemosDir = DEFAULT_IDE_DEMOS_DIR,
  runtimeLog = [],
  runtimeConfig = createDefaultRuntimeConfig(),
  originTrialConfig = createDefaultOriginTrialConfig(),
  router = new TransportRouter({ tracesDir }),
  activityBus = createActivityBus(),
} = {}) {
  const sseClients = new Set();
  const diagnosticsStore = createDiagnosticsStore({
    logPath: diagnosticsLogPath,
    router,
    activityBus,
  });

  const resolveCodeAndTransports = async (spec, body) => {
    const cfg = runtimeConfig.get();
    let allowedTransports;
    if (Array.isArray(body?.allowedTransports)) {
      allowedTransports = body.allowedTransports;
    } else {
      allowedTransports = resolveCustomIdlTransports(spec, router).matchedTransports;
    }
    if (typeof body?.code === "string" && body.code.trim()) {
      return { code: body.code, allowedTransports };
    }
    if (spec.lastSynthesis?.code) {
      return { code: spec.lastSynthesis.code, allowedTransports };
    }
    const synth = await synthesizeCustomIdl(
      { ...spec, slug: "" },
      {
        router,
        llmOptions: cfg,
        useCache: cfg.useCache !== false,
        cacheDir,
        savedIdlDir,
        activityBus,
      },
    );
    return { code: synth.code, allowedTransports: synth.resolvedTransports };
  };

  const getOriginTrialPayload = () => {
    const config = originTrialConfig.get();
    const enabledSpecs = listSavedIdlSpecs(savedIdlDir).filter((s) => s.enabled !== false && s.lastSynthesis?.code);
    const bundlePreview = buildOriginTrialBundle({
      targetOrigin: config.targetOrigin || undefined,
      savedSpecs: enabledSpecs,
      overrideSnippet: config.overrideSnippet || "",
    });
    return { ok: true, config, bundlePreview };
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

    if (pathname === "/api/host-transports") {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      const manifests = listRuntimeTransportManifests(runtimeTransportsDir);
      const installedNames = new Set(
        router
          .listTransportSchemas()
          .filter((t) => t.runtimeSynthesized)
          .map((t) => t.name),
      );
      const installed = manifests.filter((m) => installedNames.has(m.name)).map((m) => ({ ...m, installed: true }));
      const drafts = manifests.filter((m) => !installedNames.has(m.name)).map((m) => ({ ...m, installed: false }));
      sendJson(res, 200, {
        ok: true,
        allowHostSynthesis: Boolean(allowHostSynthesis),
        templates: Object.values(HOST_TRANSPORT_TEMPLATES),
        installed,
        drafts,
      });
      return;
    }

    if (pathname === "/api/host-transports/draft") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 1024 * 1024);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
        return;
      }
      try {
        const cfg = runtimeConfig.get();
        const synth = await synthesizeHostTransport({
          name: body?.name,
          description: body?.description || "",
          webidl: body?.webidl || "",
          templateId: body?.templateId || null,
          llmOptions: cfg,
        });
        const audit = auditHostTransportSource(synth.manifest.code);
        const verification = await verifyHostTransport(synth.manifest);
        const savedManifest = saveRuntimeTransportManifest(
          {
            ...synth.manifest,
            approved: false,
            verified: Boolean(verification.ok),
            platformsVerified: Object.keys(verification.platformResults || {}).filter(
              (p) => verification.platformResults[p]?.ok,
            ),
          },
          runtimeTransportsDir,
        );
        sendJson(res, 200, {
          ok: true,
          manifest: savedManifest,
          audit,
          verification,
          allowHostSynthesis: Boolean(allowHostSynthesis),
        });
      } catch (err) {
        const code = err?.code || err?.name || "Error";
        const isClientErr =
          code === "InvalidHostTransportName" ||
          code === "HostTransportAuditFailed" ||
          code === "HostTransportVerificationFailed" ||
          code === "PathEscapeError" ||
          err instanceof TypeError;
        sendJson(res, isClientErr ? 400 : 500, {
          ok: false,
          error: String(err?.message || err),
          code,
        });
      }
      return;
    }

    if (pathname === "/api/host-transports/install") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 1024 * 1024);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
        return;
      }
      if (!allowHostSynthesis && body?.userApproved !== true) {
        sendJson(res, 403, {
          ok: false,
          code: "HostSynthesisDisabled",
          error: "Host transport installation requires --allow-host-synthesis or explicit userApproved: true",
        });
        return;
      }

      let candidate = null;
      try {
        if (body?.manifest && typeof body.manifest === "object") {
          candidate = body.manifest;
        } else if (typeof body?.code === "string" && typeof body?.name === "string") {
          candidate = body;
        } else if (typeof body?.name === "string" && body.name.trim()) {
          candidate = getRuntimeTransportManifest(body.name.trim(), runtimeTransportsDir);
          if (!candidate) {
            sendJson(res, 404, {
              ok: false,
              code: "NotFound",
              error: `Runtime transport draft '${body.name.trim()}' not found`,
            });
            return;
          }
        } else {
          sendJson(res, 400, {
            ok: false,
            code: "InvalidRequest",
            error: "Install requires 'name' of a saved draft or a manifest object with 'name' and 'code'",
          });
          return;
        }
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "InvalidRequest" });
        return;
      }

      try {
        const audit = auditHostTransportSource(candidate.code);
        if (!audit.ok) {
          sendJson(res, 400, {
            ok: false,
            code: "HostTransportAuditFailed",
            error: `Static audit failed: ${audit.violations.map((v) => `${v.rule}: ${v.message}`).join("; ")}`,
            audit,
          });
          return;
        }
        const verification = await verifyHostTransport(candidate);
        if (!verification.ok) {
          sendJson(res, 400, {
            ok: false,
            code: "HostTransportVerificationFailed",
            error: verification.error || "3-OS host transport verification failed",
            verification,
          });
          return;
        }
        const saved = saveRuntimeTransportManifest(
          {
            ...candidate,
            approved: true,
            verified: true,
            platformsVerified: Object.keys(verification.platformResults || {}).filter(
              (p) => verification.platformResults[p]?.ok,
            ),
          },
          runtimeTransportsDir,
        );
        const compiled = compileRuntimeTransport(saved, { baseDir: runtimeTransportsDir });
        const transportSchema = router.registerTransport(compiled, { runtimeSynthesized: true });
        sendJson(res, 200, {
          ok: true,
          name: saved.name,
          manifest: saved,
          transportSchema,
          totalTransports: router.listTransports().length,
        });
      } catch (err) {
        const code = err?.code || err?.name || "Error";
        const status =
          code === "BuiltInTransportConflict" ||
          code === "InvalidHostTransportName" ||
          code === "HostTransportAuditFailed" ||
          code === "PathEscapeError"
            ? 400
            : 500;
        sendJson(res, status, { ok: false, error: String(err?.message || err), code });
      }
      return;
    }

    if (pathname.startsWith("/api/host-transports/")) {
      const rest = pathname.slice("/api/host-transports/".length);
      const exportMatch = /^([^/]+)\/export$/.exec(rest);
      if (exportMatch) {
        if (req.method !== "GET") {
          sendJson(res, 405, { ok: false, error: "Method not allowed" });
          return;
        }
        let name;
        try {
          name = decodeURIComponent(exportMatch[1]);
        } catch {
          sendJson(res, 400, { ok: false, error: "Invalid transport name encoding" });
          return;
        }
        try {
          const manifest = getRuntimeTransportManifest(name, runtimeTransportsDir);
          if (!manifest) {
            sendJson(res, 404, { ok: false, error: `Runtime transport '${name}' not found` });
            return;
          }
          sendJson(res, 200, {
            ok: true,
            filename: `src/transports/${manifest.name}.js`,
            code: exportPermanentTransportModule(manifest),
          });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
        }
        return;
      }

      if (req.method !== "DELETE") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let name;
      try {
        name = decodeURIComponent(rest);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid transport name encoding" });
        return;
      }
      try {
        const unregistered = router.unregisterTransport(name);
        const deleted = deleteRuntimeTransportManifest(name, runtimeTransportsDir);
        sendJson(res, 200, {
          ok: true,
          unregistered,
          deleted,
          totalTransports: router.listTransports().length,
        });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
      }
      return;
    }

    if (pathname === "/api/ide-demos") {
      if (req.method === "GET") {
        sendJson(res, 200, {
          ok: true,
          starters: IDE_DEMO_STARTERS,
          saved: listIdeDemos(ideDemosDir),
        });
        return;
      }
      if (req.method === "POST") {
        try {
          const body = await readJsonBody(req, 1024 * 1024);
          const demo = saveIdeDemo(body, ideDemosDir);
          sendJson(res, 200, {
            ok: true,
            demo,
            saved: listIdeDemos(ideDemosDir),
          });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "InvalidIdeDemo" });
        }
        return;
      }
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (pathname.startsWith("/api/ide-demos/")) {
      let id;
      try {
        id = decodeURIComponent(pathname.slice("/api/ide-demos/".length));
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid IDE demo id encoding" });
        return;
      }
      if (req.method === "GET") {
        try {
          const demo = getIdeDemo(id, ideDemosDir);
          if (!demo) {
            sendJson(res, 404, { ok: false, error: `IDE demo '${id}' not found` });
            return;
          }
          sendJson(res, 200, { ok: true, demo });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
        }
        return;
      }
      if (req.method === "DELETE") {
        try {
          const deleted = deleteIdeDemo(id, ideDemosDir);
          sendJson(res, 200, { ok: true, deleted });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
        }
        return;
      }
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (pathname === "/api/ide-generate") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 1024 * 1024);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
        return;
      }
      try {
        const cfg = runtimeConfig.get();
        const result = await generateIdeDemo({
          prompt: body?.prompt || "",
          apiStyle: body?.apiStyle || "proxy",
          specContext: body?.specContext || null,
          router,
          llmOptions: cfg,
        });
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        const code = err?.code || err?.name || "Error";
        const status = code === "InvalidIdeDemo" || code === "ForbiddenDomSink" || err instanceof TypeError ? 400 : 500;
        sendJson(res, status, { ok: false, error: String(err?.message || err), code });
      }
      return;
    }

    if (pathname === "/api/discover-api") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 1024 * 1024);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
        return;
      }
      try {
        const cfg = runtimeConfig.get();
        const reqPayload = body?.request && typeof body.request === "object" ? body.request : body;
        const resMat = await discoverAndMaterializeApi({
          request: reqPayload,
          router,
          llmOptions: cfg,
          useCache: cfg.useCache,
          cacheDir,
          activityBus,
        });
        sendJson(res, 200, {
          ok: true,
          status: resMat.status,
          plan: resMat.plan,
          provenance: resMat.provenance,
          code: resMat.code || null,
          error: resMat.error || null,
        });
      } catch (err) {
        const code = err?.code || err?.name || "Error";
        const status = code === "InvalidDiscoveryRequest" || err instanceof TypeError ? 400 : 500;
        sendJson(res, status, { ok: false, error: String(err?.message || err), code });
      }
      return;
    }

    if (pathname === "/api/hf-models") {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      const q = reqUrl.searchParams.get("q") || "";
      const task = reqUrl.searchParams.get("task") || "";
      const limit = Number(reqUrl.searchParams.get("limit") || 24);
      const data = searchHfCatalog({ query: q, task, limit });
      sendJson(res, 200, { ok: true, ...data });
      return;
    }

    if (pathname === "/api/hf-models/inspect") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 65536);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        return;
      }
      try {
        const model = await inspectHfModel(body?.modelId || "", {
          offline: Boolean(body?.offline),
        });
        sendJson(res, 200, { ok: true, model });
      } catch (err) {
        const status = err?.code === "InvalidHfModelId" || err instanceof TypeError ? 400 : 500;
        sendJson(res, status, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
      }
      return;
    }

    if (pathname === "/api/hf-models/design-api") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 262144);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        return;
      }
      try {
        const cfg = runtimeConfig.get();
        const model = body?.model && body.model.hfId
          ? body.model
          : await inspectHfModel(body?.modelId || "", { offline: Boolean(body?.offline) });
        const designed = await designWebApiForHfModel({
          modelMeta: model,
          runtimeMode: body?.runtimeMode || "simulated",
          customGoal: body?.customGoal || "",
          mountOverride: body?.mountOverride || "",
          llmOptions: cfg,
        });
        const design = designed.design;
        let saved = null;
        let verification = null;

        if (body?.saveAndSynthesize !== false) {
          const validated = validateIdlSpecInput(
            {
              slug: design.slug,
              title: design.title,
              mount: design.mount,
              transport: design.transport,
              idl: design.idl,
              notes: design.notes,
              sampleTest: design.sampleTest,
              enabled: Boolean(body?.enabled),
            },
            router.listTransports(),
          );
          const idlContract = parseWebIdlContract(validated.idl, validated.mount);
          verification = await verifyCustomIdlShim(validated, design.shimCode, {
            allowedTransports: [],
            idlContract,
            router,
          });
          const specHash = sha256Hex(JSON.stringify({ mount: validated.mount, idl: validated.idl, transport: validated.transport }));
          const provenance = {
            artifactKey: `custom-idl-${validated.slug}`,
            specHash,
            mount: validated.mount,
            transport: "pure-js",
            format: "webidl",
            sourceKind: "hf-api-studio",
            slug: validated.slug,
            hfId: design.hfId,
            runtimeMode: design.runtimeMode,
            materialized: true,
            provider: "hf-api-studio",
            model: design.hfId,
            verification,
            cached: false,
            synthesisMs: 1,
          };
          saved = saveIdlSpec(
            {
              ...validated,
              lastSynthesis: {
                code: design.shimCode,
                provider: "hf-api-studio",
                model: design.hfId,
                verification,
                resolvedTransports: [],
                provenance,
              },
            },
            savedIdlDir,
          );
        }

        sendJson(res, 200, {
          ok: true,
          model: designed.model,
          design,
          spec: saved,
          code: design.shimCode,
          verification,
        });
      } catch (err) {
        const status = err?.code === "InvalidHfModelId" || err instanceof TypeError ? 400 : 500;
        sendJson(res, status, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
      }
      return;
    }

    if (pathname === "/api/diagnostics") {
      if (req.method === "GET") {
        const snap = diagnosticsStore.getSnapshot();
        const reportId = reqUrl.searchParams.get("id") || null;
        sendJson(res, 200, {
          ok: true,
          ...snap,
          markdownReport: diagnosticsStore.formatMarkdownReport(reportId),
        });
        return;
      }
      if (req.method === "POST") {
        let body;
        try {
          body = await readJsonBody(req, 512 * 1024);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: String(err?.message || err) });
          return;
        }
        const recorded = Array.isArray(body?.events)
          ? diagnosticsStore.recordBatch(body.events)
          : body?.event
            ? [diagnosticsStore.record(body.event)]
            : [diagnosticsStore.record(body)];
        sendJson(res, 200, {
          ok: true,
          recorded,
          summary: diagnosticsStore.getSnapshot().summary,
        });
        return;
      }
      if (req.method === "DELETE") {
        diagnosticsStore.clear();
        sendJson(res, 200, { ok: true, summary: diagnosticsStore.getSnapshot().summary });
        return;
      }
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (pathname === "/api/diagnostics/heal") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 131072);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        return;
      }
      try {
        const diag = body?.diagnosticId ? diagnosticsStore.getById(body.diagnosticId) : body?.diagnostic || null;
        const cfg = runtimeConfig.get();
        const result = await executeSelfHeal({
          diagnostic: diag,
          actionKind: body?.actionKind || "advise-fix",
          origin: body?.origin || diag?.origin || "",
          transport: body?.transport || diag?.transport || "",
          slug: body?.slug || "",
          mount: body?.mount || diag?.mount || "",
          router,
          savedIdlDir,
          runtimeTransportsDir,
          allowHostSynthesis,
          cacheDir,
          llmOptions: cfg,
          activityBus,
        });
        sendJson(res, 200, result);
      } catch (err) {
        const status = err?.code === "HostSynthesisDisabled" ? 403 : err instanceof TypeError ? 400 : 500;
        sendJson(res, status, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
      }
      return;
    }

    if (pathname === "/api/ide-export") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      try {
        const body = await readJsonBody(req, 1024 * 1024);
        const validated = validateIdeDemoInput(body);
        const html = exportStandaloneIdeHtml(validated);
        sendJson(res, 200, {
          ok: true,
          filename: `${validated.id}.html`,
          html,
        });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "InvalidIdeDemo" });
      }
      return;
    }

    if (pathname === "/api/transports") {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      const schemas = router.listTransportSchemas();
      sendJson(res, 200, { ok: true, count: schemas.length, transports: schemas });
      return;
    }

    if (pathname === "/api/transport-call") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 1024 * 1024);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
        return;
      }
      const transport = typeof body?.transport === "string" ? body.transport.trim() : "";
      const method = typeof body?.method === "string" ? body.method.trim() : "";
      const params = body?.params && typeof body.params === "object" ? body.params : {};
      if (!transport || !method) {
        sendJson(res, 400, {
          ok: false,
          error: "transport and method must be non-empty strings",
          code: "InvalidRequest",
        });
        return;
      }

      const addr = server.address();
      const hostHeader = req.headers.host || (addr && typeof addr === "object" ? `127.0.0.1:${addr.port}` : "127.0.0.1");
      const callerOrigin = req.headers.origin || `http://${hostHeader}`;
      const t0 = Date.now();
      try {
        const result = await router.call(callerOrigin, transport, method, params);
        sendJson(res, 200, {
          ok: true,
          transport,
          method,
          result,
          durationMs: Date.now() - t0,
        });
      } catch (err) {
        const code = err?.code || err?.name || "Error";
        const status = code === "ConsentDenied" || code === "ConsentRevoked" || code === "OriginNotAllowed" ? 403 : 400;
        sendJson(res, status, {
          ok: false,
          error: String(err?.message || err),
          code,
        });
      }
      return;
    }

    if (pathname === "/api/permissions") {
      if (req.method === "GET") {
        sendJson(res, 200, { ok: true, ...router.getPermissionsSnapshot() });
        return;
      }
      if (req.method === "POST") {
        try {
          const body = await readJsonBody(req, 16384);
          const action = String(body.action || "").trim();
          if (action === "set-auto-grant") {
            const snap = router.setAutoConsent(Boolean(body.enabled));
            sendJson(res, 200, { ok: true, ...snap });
            return;
          }
          if (action === "resolve-consent") {
            if (!body.origin || !body.transport) {
              sendJson(res, 400, { ok: false, error: "resolve-consent requires origin and transport" });
              return;
            }
            const resolved = router.resolvePendingConsent(
              String(body.origin),
              String(body.transport),
              Boolean(body.allowed),
            );
            sendJson(res, 200, { ok: true, resolved, ...router.getPermissionsSnapshot() });
            return;
          }
          if (action === "grant") {
            if (!body.origin || !body.transport) {
              sendJson(res, 400, { ok: false, error: "grant requires origin and transport" });
              return;
            }
            const snap = router.grant(String(body.origin), String(body.transport));
            sendJson(res, 200, { ok: true, ...snap });
            return;
          }
          if (action === "revoke") {
            if (!body.origin || !body.transport) {
              sendJson(res, 400, { ok: false, error: "revoke requires origin and transport" });
              return;
            }
            router.revoke(String(body.origin), String(body.transport));
            sendJson(res, 200, { ok: true, ...router.getPermissionsSnapshot() });
            return;
          }
          sendJson(res, 400, { ok: false, error: `Unknown permissions action '${action}'` });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        }
        return;
      }
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (pathname === "/api/transport-sim") {
      if (req.method === "GET") {
        sendJson(res, 200, { ok: true, ...router.middleware.getStatus() });
        return;
      }
      if (req.method === "POST") {
        try {
          const body = await readJsonBody(req, 65536);
          const action = String(body.action || "").trim();
          const extra = {};
          if (action === "set-faults") {
            extra.faults = router.middleware.setFaults(body.faults || body);
          } else if (action === "clear-faults") {
            extra.faults = router.middleware.clearFaults();
          } else if (action === "start-record") {
            extra.recording = router.middleware.startRecording(body.slug);
          } else if (action === "stop-record") {
            extra.trace = router.middleware.stopRecording(tracesDir);
          } else if (action === "start-replay") {
            extra.replay = router.middleware.startReplay(body.slug || body.trace, {
              speed: body.speed,
              loop: body.loop,
              dir: tracesDir,
            });
          } else if (action === "stop-replay") {
            extra.stopped = router.middleware.stopReplay();
          } else if (action === "delete-trace") {
            extra.deleted = router.middleware.deleteTrace(body.slug, tracesDir);
          } else if (action === "reset-telemetry") {
            router.middleware.resetTelemetry();
          } else {
            sendJson(res, 400, { ok: false, error: `Unknown transport-sim action '${action}'` });
            return;
          }
          sendJson(res, 200, { ok: true, ...extra, ...router.middleware.getStatus() });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        }
        return;
      }
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (pathname === "/api/idl-interop") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      let spec;
      try {
        body = await readJsonBody(req, 65536);
        spec = resolveSpecFromBody(body, savedIdlDir);
      } catch (err) {
        sendJson(res, err?.statusCode || 400, { ok: false, error: String(err?.message || err) });
        return;
      }
      try {
        const cfg = runtimeConfig.get();
        const result = await runDifferentialInterop(spec, {
          modelA: body.modelA || cfg,
          modelB: body.modelB || cfg,
          wptModel: body.wptModel || (cfg.mock ? { mock: true } : cfg),
          router,
          useCache: cfg.useCache !== false,
          cacheDir,
          activityBus,
        });
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (pathname === "/api/idl-bakeoff/presets") {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      sendJson(res, 200, { ok: true, presets: BAKEOFF_PRESETS });
      return;
    }

    if (pathname === "/api/idl-bakeoff") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let proposalA;
      let proposalB;
      let taskPrompt = "";
      try {
        const body = await readJsonBody(req, 131072);
        if (body.presetId) {
          const preset = BAKEOFF_PRESETS.find((p) => p.id === String(body.presetId));
          if (!preset) {
            sendJson(res, 404, { ok: false, error: `Unknown bakeoff preset '${body.presetId}'` });
            return;
          }
          proposalA = preset.proposalA;
          proposalB = preset.proposalB;
          taskPrompt = body.taskPrompt || preset.taskPrompt;
        } else {
          proposalA = body.proposalA;
          proposalB = body.proposalB;
          taskPrompt = body.taskPrompt || "";
        }
        if (!proposalA || !proposalB) {
          sendJson(res, 400, { ok: false, error: "Bake-off requires presetId or both proposalA and proposalB" });
          return;
        }
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        return;
      }
      try {
        const cfg = runtimeConfig.get();
        const result = await runErgonomicsBakeOff({
          proposalA,
          proposalB,
          taskPrompt,
          router,
          llmOptions: cfg,
          cacheDir,
          activityBus,
        });
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (pathname === "/api/idl-audit") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      let spec;
      try {
        body = await readJsonBody(req, 131072);
        spec = resolveSpecFromBody(body, savedIdlDir);
      } catch (err) {
        sendJson(res, err?.statusCode || 400, { ok: false, error: String(err?.message || err) });
        return;
      }
      try {
        const { code, allowedTransports } = await resolveCodeAndTransports(spec, body);
        const audit = await runBoundaryAudit(spec, code, {
          allowedTransports,
          llmOptions: runtimeConfig.get(),
        });
        sendJson(res, 200, { ok: true, spec, allowedTransports, ...audit });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (pathname === "/api/idl-crystallize") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 131072);
        if (!Array.isArray(body.discoveredCalls) || body.discoveredCalls.length === 0) {
          sendJson(res, 400, { ok: false, error: "discoveredCalls must be a non-empty array" });
          return;
        }
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        return;
      }
      try {
        const cfg = runtimeConfig.get();
        const result = await crystallizeDesirePaths(body.discoveredCalls, {
          slug: body.slug || "",
          title: body.title || "",
          mount: body.mount || "",
          router,
          llmOptions: cfg,
        });
        let savedSpec = null;
        if (body.save === true) {
          const validated = validateIdlSpecInput(
            {
              slug: result.slug,
              title: result.title,
              mount: result.mount,
              transport: result.transport,
              idl: result.idl,
              notes: result.notes,
              sampleTest: result.sampleTest,
              enabled: Boolean(body.enabled),
            },
            router.listTransports(),
          );
          savedSpec = saveIdlSpec(validated, savedIdlDir);
        }
        sendJson(res, 200, { ok: true, ...result, ...(savedSpec ? { savedSpec } : {}) });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (pathname === "/api/idl-graduate") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let spec;
      try {
        const body = await readJsonBody(req, 65536);
        spec = resolveSpecFromBody(body, savedIdlDir);
      } catch (err) {
        sendJson(res, err?.statusCode || 400, { ok: false, error: String(err?.message || err) });
        return;
      }
      try {
        const scaffolds = generateEngineScaffolds(spec, { router });
        sendJson(res, 200, { ok: true, ...scaffolds });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (pathname === "/api/surface-worker-check") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      let spec;
      try {
        body = await readJsonBody(req, 131072);
        spec = resolveSpecFromBody(body, savedIdlDir);
      } catch (err) {
        sendJson(res, err?.statusCode || 400, { ok: false, error: String(err?.message || err) });
        return;
      }
      try {
        const { code, allowedTransports } = await resolveCodeAndTransports(spec, body);
        const result = await verifyWorkerExposure(spec, code, { allowedTransports });
        let bridgeSnippet = "";
        try {
          bridgeSnippet = buildWorkerBridgeSnippet(spec.mount);
        } catch {}
        sendJson(res, 200, { ok: true, spec, ...result, bridgeSnippet });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (pathname === "/api/surface-css-presets") {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      sendJson(res, 200, { ok: true, presets: CSS_PRIMITIVE_PRESETS });
      return;
    }

    if (pathname === "/api/surface-css-primitive") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 1024 * 1024);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        return;
      }
      try {
        const result = synthesizeCssPrimitiveSpec({
          presetId: body?.presetId,
          tagName: body?.tagName,
          mode: body?.mode,
          cssProperties: body?.cssProperties,
          shaderPreset: body?.shaderPreset,
          description: body?.description,
        });
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (pathname === "/api/surface-blueprints") {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      sendJson(res, 200, { ok: true, blueprints: PLATFORM_PRIMITIVE_BLUEPRINTS });
      return;
    }

    if (pathname === "/api/surface-design") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 131072);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
        return;
      }
      try {
        const cfg = runtimeConfig.get();
        const result = await designWebPrimitive({
          prompt: body?.prompt || "",
          track: body?.track || "auto",
          blueprintId: body?.blueprintId || "",
          llmOptions: cfg,
          activityBus,
        });
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        const status = err instanceof TypeError || /Unknown platform primitive/i.test(String(err?.message || "")) ? 400 : 500;
        sendJson(res, status, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
      }
      return;
    }

    if (pathname === "/api/ai-assist") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 262144);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
        return;
      }
      try {
        const cfg = runtimeConfig.get();
        const result = await runAiCopilot({
          task: body?.task || "auto",
          prompt: body?.prompt || "",
          page: body?.page || "",
          diagnosticId: body?.diagnosticId || "",
          diagnostic: body?.diagnostic || null,
          context: body?.context && typeof body.context === "object" ? body.context : {},
          router,
          diagnosticsStore,
          llmOptions: cfg,
          savedIdlDir,
          runtimeTransportsDir,
          cacheDir,
          allowHostSynthesis,
          activityBus,
        });
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        const status = err instanceof TypeError ? 400 : 500;
        sendJson(res, status, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
      }
      return;
    }

    if (pathname === "/api/build-suite") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 262144);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
        return;
      }
      try {
        const cfg = runtimeConfig.get();
        const result = await buildCapabilitySuite({
          prompt: body?.prompt || "",
          preferredTransport: body?.preferredTransport || "auto",
          includeHostTransport: body?.includeHostTransport ?? "auto",
          saveToStudio: Boolean(body?.saveToStudio),
          router,
          llmOptions: cfg,
          cacheDir,
          savedIdlDir,
          runtimeTransportsDir,
          allowHostSynthesis,
          activityBus,
        });
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        const status = err instanceof TypeError ? 400 : 500;
        sendJson(res, status, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
      }
      return;
    }

    if (pathname === "/api/surface-element") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 65536);
        if (!body.tagName || typeof body.tagName !== "string") {
          sendJson(res, 400, { ok: false, error: "tagName is required" });
          return;
        }
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        return;
      }
      try {
        const cfg = runtimeConfig.get();
        const result = await synthesizeElementSpec({
          tagName: body.tagName,
          attributes: body.attributes || [],
          specText: body.specText || body.behavior || "",
          transport: body.transport || "pure-js",
          router,
          llmOptions: cfg,
          activityBus,
        });
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        const msg = String(err?.message || err);
        const status = /Invalid custom element tag|Unknown transport|cannot be combined/i.test(msg) ? 400 : 500;
        sendJson(res, status, { ok: false, error: msg });
      }
      return;
    }

    if (pathname === "/api/devrel-packets") {
      if (req.method === "GET") {
        const packets = listFeaturePackets(devrelPacketsDir);
        sendJson(res, 200, { ok: true, packets });
        return;
      }
      if (req.method === "POST") {
        try {
          const body = await readJsonBody(req, 1024 * 1024);
          const packet = saveFeaturePacket(body, devrelPacketsDir);
          sendJson(res, 200, {
            ok: true,
            packet,
            denominators: computeFrictionDenominators(packet.friction || []),
          });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        }
        return;
      }
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (pathname.startsWith("/api/devrel-packets/")) {
      const rest = pathname.slice("/api/devrel-packets/".length);
      const frictionMatch = /^([^/]+)\/friction$/.exec(rest);
      if (frictionMatch) {
        if (req.method !== "POST") {
          sendJson(res, 405, { ok: false, error: "Method not allowed" });
          return;
        }
        let slug;
        try {
          slug = decodeURIComponent(frictionMatch[1]);
        } catch {
          sendJson(res, 400, { ok: false, error: "Invalid feature packet slug encoding" });
          return;
        }
        try {
          const body = await readJsonBody(req, 1024 * 1024);
          const result = recordFrictionItem(slug, body, devrelPacketsDir);
          activityBus?.emit?.({
            type: "devrel:friction",
            slug: result.packet.slug,
            item: result.item,
            denominators: result.denominators,
            ts: Date.now(),
          });
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        }
        return;
      }

      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let slug;
      try {
        slug = decodeURIComponent(rest);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid feature packet slug encoding" });
        return;
      }
      try {
        const packet = getFeaturePacket(slug, devrelPacketsDir);
        if (!packet) {
          sendJson(res, 404, { ok: false, error: `Feature packet '${slug}' not found` });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          packet,
          denominators: computeFrictionDenominators(packet.friction || []),
        });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (pathname === "/api/devrel-dx-check") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 1024 * 1024);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        return;
      }

      const rawSlug = typeof body?.slug === "string" ? body.slug.trim() : "";
      let existingPacket = null;
      if (rawSlug) {
        try {
          existingPacket = getFeaturePacket(rawSlug, devrelPacketsDir);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: String(err?.message || err) });
          return;
        }
      }

      let spec = null;
      try {
        spec = resolveSpecFromBody(body, savedIdlDir);
      } catch (err) {
        if (!existingPacket) {
          sendJson(res, err?.statusCode || 400, { ok: false, error: String(err?.message || err) });
          return;
        }
      }

      try {
        let dxResult;
        let rehearsal;
        if (spec) {
          const { code, allowedTransports } = await resolveCodeAndTransports(spec, body);
          dxResult = await runDxFrictionCheck(spec, code, {
            router,
            allowedTransports,
            auditResult: body.auditResult || null,
            interopResult: body.interopResult || null,
          });
          rehearsal = buildReviewRehearsal({
            spec,
            packet: existingPacket,
            dxResult,
            auditResult: body.auditResult || null,
            interopResult: body.interopResult || null,
            ergonomicsResult: body.ergonomicsResult || null,
          });
        } else {
          const friction = Array.isArray(existingPacket.friction) ? existingPacket.friction : [];
          dxResult = {
            slug: existingPacket.slug,
            mount: existingPacket.feature?.mount || "",
            checks: [],
            observedFriction: friction.filter((f) => f?.sourceClass !== "hypothesis/question"),
            hypotheses: friction.filter((f) => f?.sourceClass === "hypothesis/question"),
            denominators: computeFrictionDenominators(friction),
            durationMs: 0,
          };
          rehearsal = buildReviewRehearsal({
            spec: {
              slug: existingPacket.slug,
              title: existingPacket.feature?.name || existingPacket.slug,
              mount: existingPacket.feature?.mount || "",
            },
            packet: existingPacket,
            dxResult,
            auditResult: body.auditResult || null,
            interopResult: body.interopResult || null,
            ergonomicsResult: body.ergonomicsResult || null,
          });
        }

        let mergedPacket = existingPacket;
        if (existingPacket) {
          const nextReadiness = { ...(existingPacket.readiness || {}) };
          for (const [dim, status] of Object.entries(rehearsal.readinessUpdate || {})) {
            if (status && (status !== "unknown" || !nextReadiness[dim])) {
              nextReadiness[dim] = status;
            }
          }
          const nextHistory = [
            ...(Array.isArray(existingPacket.history) ? existingPacket.history : []),
            {
              at: new Date().toISOString(),
              kind: "dx-check",
              summary: `Ran DevRel DX check (${dxResult.checks.length} checks, ${dxResult.denominators?.inventoryTested ?? 0} tested).`,
            },
          ];
          mergedPacket = saveFeaturePacket(
            {
              ...existingPacket,
              readiness: nextReadiness,
              history: nextHistory,
            },
            devrelPacketsDir,
          );
        }

        sendJson(res, 200, { ok: true, dxResult, rehearsal, packet: mergedPacket });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (pathname === "/api/origin-trial") {
      if (req.method === "GET") {
        sendJson(res, 200, getOriginTrialPayload());
        return;
      }
      if (req.method === "POST") {
        try {
          const body = await readJsonBody(req, 65536);
          const patch = {};
          const rawTarget =
            body.targetOrigin !== undefined ? body.targetOrigin : body.targetUrl !== undefined ? body.targetUrl : undefined;
          if (rawTarget !== undefined) {
            if (rawTarget === null || rawTarget === "") {
              patch.targetOrigin = null;
              patch.targetUrl = null;
            } else {
              const validated = validateTargetOrigin(String(rawTarget));
              patch.targetOrigin = validated.origin;
              patch.targetUrl = validated.url;
              router.allowedOrigins.add(validated.origin);
            }
          }
          if (Object.prototype.hasOwnProperty.call(body, "headerRules")) {
            if (!Array.isArray(body.headerRules)) {
              sendJson(res, 400, { ok: false, error: "headerRules must be an array" });
              return;
            }
            patch.headerRules = body.headerRules;
          }
          if (Object.prototype.hasOwnProperty.call(body, "overrideSnippet")) {
            if (typeof body.overrideSnippet !== "string") {
              sendJson(res, 400, { ok: false, error: "overrideSnippet must be a string" });
              return;
            }
            patch.overrideSnippet = body.overrideSnippet;
          }
          originTrialConfig.update(patch);
          sendJson(res, 200, getOriginTrialPayload());
        } catch (err) {
          sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        }
        return;
      }
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (pathname === "/api/activity") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: true, ...activityBus.getSnapshot() }, null, 2));
      return;
    }

    if (pathname === "/api/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      res.flushHeaders?.();
      const sendEvent = (eventName, payload) => {
        if (res.writableEnded || res.destroyed) return;
        res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
      };
      sendEvent("snapshot", {
        ...activityBus.getSnapshot(),
        diagnosticsSummary: diagnosticsStore.getSnapshot().summary,
      });
      const unsub = activityBus.subscribe((evt) => sendEvent("activity", evt));
      const pingTimer = setInterval(() => {
        if (!res.writableEnded && !res.destroyed) res.write(": ping\n\n");
      }, 15_000);
      pingTimer.unref?.();

      const clientEntry = {
        close() {
          clearInterval(pingTimer);
          unsub();
          sseClients.delete(clientEntry);
          if (!res.writableEnded) {
            try { res.end(); } catch {}
          }
        },
      };
      sseClients.add(clientEntry);
      req.on("close", () => clientEntry.close());
      return;
    }

    if (pathname === "/api/config") {
      if (req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const patch = {};
          if (Object.prototype.hasOwnProperty.call(body, "provider")) {
            const p = body.provider ? String(body.provider).trim().toLowerCase() : "";
            const norm = p === "gemini" ? "google" : p;
            if (norm && !Object.prototype.hasOwnProperty.call(MODEL_CATALOG, norm)) {
              res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
              res.end(JSON.stringify({ ok: false, error: `Unknown provider '${norm}'` }));
              return;
            }
            patch.provider = norm || undefined;
            if (norm) patch.mock = norm === "mock";
          }
          if (Object.prototype.hasOwnProperty.call(body, "model")) {
            const m = body.model ? String(body.model).trim() : "";
            if (m.length > 120) {
              res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
              res.end(JSON.stringify({ ok: false, error: "Model name too long" }));
              return;
            }
            patch.model = m || undefined;
          }
          if (Object.prototype.hasOwnProperty.call(body, "googleApi")) {
            const g = body.googleApi ? String(body.googleApi).trim() : "";
            if (g && g !== "interactions" && g !== "generateContent") {
              res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
              res.end(JSON.stringify({ ok: false, error: `Invalid googleApi '${g}'` }));
              return;
            }
            patch.googleApi = g || undefined;
          }
          if (Object.prototype.hasOwnProperty.call(body, "useCache")) {
            patch.useCache = Boolean(body.useCache);
          }

          const updated = runtimeConfig.update(patch);
          const resolved = resolveProvider(process.env, updated);
          res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          res.end(JSON.stringify({ ok: true, current: updated, resolved }, null, 2));
          return;
        } catch (err) {
          res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
          return;
        }
      }

      const current = runtimeConfig.get();
      const resolved = resolveProvider(process.env, current);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(
        JSON.stringify(
          {
            ok: true,
            current,
            resolved,
            envProviders: detectAvailableProviders(process.env),
            catalog: MODEL_CATALOG,
          },
          null,
          2,
        ),
      );
      return;
    }

    if (pathname === "/api/idl-draft") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, 32768);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
        return;
      }
      if (!body || typeof body.prompt !== "string" || !body.prompt.trim()) {
        sendJson(res, 400, { ok: false, error: "Request body requires a non-empty 'prompt' string", code: "InvalidPrompt" });
        return;
      }
      try {
        const cfg = runtimeConfig.get();
        const result = await draftWebIdlFromDescription({
          prompt: body.prompt,
          transportHint: body.transportHint || "auto",
          router,
          llmOptions: cfg,
          activityBus,
        });
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        const status = err instanceof TypeError ? 400 : 500;
        sendJson(res, status, { ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (pathname === "/api/idl-specs") {
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(
          JSON.stringify(
            {
              ok: true,
              specs: listSavedIdlSpecs(savedIdlDir),
              templates: STARTER_IDL_TEMPLATES,
              transports: router.listTransportSchemas(),
            },
            null,
            2,
          ),
        );
        return;
      }

      if (req.method === "POST") {
        let body;
        let saved;
        try {
          body = await readJsonBody(req, 65536);
          const validated = validateIdlSpecInput(body, router.listTransports());
          saved = saveIdlSpec(validated, savedIdlDir);
        } catch (err) {
          res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
          return;
        }

        if (body.synthesize === true) {
          try {
            const cfg = runtimeConfig.get();
            const synthRes = await synthesizeCustomIdl(saved, {
              router,
              llmOptions: cfg,
              useCache: cfg.useCache !== false,
              cacheDir,
              savedIdlDir,
              activityBus,
            });
            res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
            res.end(
              JSON.stringify(
                {
                  ok: true,
                  spec: synthRes.spec,
                  code: synthRes.code,
                  verification: synthRes.verification,
                  provenance: synthRes.provenance,
                  resolvedTransports: synthRes.resolvedTransports,
                  idlContract: synthRes.idlContract,
                  cached: synthRes.cached,
                },
                null,
                2,
              ),
            );
          } catch (err) {
            res.writeHead(500, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
            res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
          }
          return;
        }

        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ ok: true, spec: saved }, null, 2));
        return;
      }

      res.writeHead(405, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
      return;
    }

    if (pathname.startsWith("/api/idl-specs/")) {
      let slug;
      try {
        slug = decodeURIComponent(pathname.slice("/api/idl-specs/".length));
      } catch {
        res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ ok: false, error: "Invalid spec slug encoding" }));
        return;
      }

      if (req.method === "GET") {
        try {
          const spec = getSavedIdlSpec(slug, savedIdlDir);
          if (!spec) {
            res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
            res.end(JSON.stringify({ ok: false, error: `Saved spec '${slug}' not found` }));
            return;
          }
          res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          res.end(JSON.stringify({ ok: true, spec }, null, 2));
        } catch (err) {
          res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
        }
        return;
      }

      if (req.method === "DELETE") {
        try {
          const deleted = deleteSavedIdlSpec(slug, savedIdlDir);
          res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          res.end(JSON.stringify({ ok: true, deleted }));
        } catch (err) {
          res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
        }
        return;
      }

      res.writeHead(405, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
      return;
    }

    if (pathname === "/api/nav-status") {
      const pageParam = reqUrl.searchParams.get("page") || "/";
      let relPath = String(pageParam).split(/[?#]/)[0].replace(/^\/+/, "");
      if (!relPath) relPath = "index.html";
      if (!path.extname(relPath)) relPath = `${relPath}.html`;
      const resolved = resolveSafeFile(demosDir, relPath);
      if (!resolved || !resolved.endsWith(".html")) {
        res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ ok: false, error: "Demo page not found" }));
        return;
      }

      const normalizedRel = path.relative(path.resolve(demosDir), resolved).split(path.sep).join("/");
      const rawHtml = fs.readFileSync(resolved, "utf8");
      const fetchSpec = async (specUrl) => {
        const parsed = new URL(specUrl);
        if (parsed.origin !== "http://127.0.0.1") {
          throw new Error(`Refused to fetch non-local spec URL: ${specUrl}`);
        }
        let decodedPath;
        try {
          decodedPath = decodeURIComponent(parsed.pathname);
        } catch {
          throw new Error(`Invalid local spec path: ${parsed.pathname}`);
        }
        const specFile = resolveSafeFile(demosDir, decodedPath);
        if (!specFile) {
          throw new Error(`Local spec file not found: ${parsed.pathname}`);
        }
        return fs.readFileSync(specFile, "utf8");
      };

      try {
        const specs = await extractCapabilitySpecs(rawHtml, { baseUrl: "http://127.0.0.1/", fetchSpec });
        const eagerSpecs = specs.filter((s) => s.mode !== "lazy-proxy");
        const cfg = runtimeConfig.get();
        const providerInfo = resolveProvider(process.env, cfg);
        const useCache = cfg.useCache !== false;
        const mounts = eagerSpecs.map((s) => s.mount);
        const allEagerCached = eagerSpecs.every((spec) =>
          Boolean(
            getCachedArtifact(
              computeEagerArtifactKey(spec, router.getTransportSchema(spec.transport), providerInfo),
              cacheDir,
            )?.code,
          ),
        );
        const eager = eagerSpecs.length > 0;
        const cached = eager ? (useCache && allEagerCached) : true;
        const needsSynthesis = eager && !cached;

        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(
          JSON.stringify(
            {
              ok: true,
              page: `/${normalizedRel}`,
              eager,
              cached,
              needsSynthesis,
              mounts,
              provider: providerInfo.provider,
              model: providerInfo.model,
              googleApi: providerInfo.googleApi,
            },
            null,
            2,
          ),
        );
      } catch (err) {
        res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
      }
      return;
    }

    if (pathname === "/api/demo-source") {
      const page = reqUrl.searchParams.get("page") || "/index.html";
      const data = extractDemoSource(demosDir, page, router.listTransportSchemas());
      if (!data) {
        res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Demo page not found" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: true, ...data }, null, 2));
      return;
    }

    if (pathname === "/api/provenance") {
      const disk = listCachedArtifacts(cacheDir).map((a) => ({
        artifactKey: a.artifactKey,
        specHash: a.specHash,
        mount: a.mount,
        transport: a.transport,
        format: a.format,
        sourceKind: a.sourceKind,
        integrity: a.integrity,
        provider: a.provider,
        model: a.model,
        googleApi: a.googleApi ?? null,
        attempts: a.attempts,
        verification: a.verification,
        synthesisMs: a.synthesisMs,
        generatedAt: a.generatedAt,
        code: a.code,
      }));
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: true, artifacts: disk, recentEvents: runtimeLog.slice(-30) }, null, 2));
      return;
    }

    let relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    if (!path.extname(relPath) && !relPath.endsWith("/")) {
      const withHtml = `${relPath}.html`;
      if (fs.existsSync(path.join(demosDir, withHtml))) relPath = withHtml;
    }
    const resolved = resolveSafeFile(demosDir, relPath);
    if (!resolved) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    if (ext === ".html") {
      const rawHtml = fs.readFileSync(resolved, "utf8");
      const permSnap = router?.getPermissionsSnapshot?.() || { autoConsent: Boolean(router?.autoConsent), pending: [] };
      const providerInfo = resolveProvider(process.env, runtimeConfig.get());
      const diagSummary = diagnosticsStore.getSnapshot().summary;
      const renderedHtml = renderWorkbenchSsrHtml(rawHtml, {
        pathname,
        searchParams: reqUrl.searchParams,
        providerInfo,
        autoConsent: Boolean(permSnap.autoConsent),
        pendingConsents: Array.isArray(permSnap.pending) ? permSnap.pending : [],
        diagnosticsTotal: diagSummary?.total || 0,
      });
      res.writeHead(200, {
        "content-type": MIME_BY_EXT[ext] || "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(renderedHtml);
      return;
    }

    if (ext === ".css" || ext === ".js" || ext === ".mjs") {
      const stat = fs.statSync(resolved);
      const etag = `"${Math.trunc(stat.mtimeMs)}-${stat.size}"`;
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, {
          etag,
          "cache-control": "no-cache",
        });
        res.end();
        return;
      }
      res.writeHead(200, {
        "content-type": MIME_BY_EXT[ext] || "application/octet-stream",
        etag,
        "cache-control": "no-cache",
      });
      fs.createReadStream(resolved).pipe(res);
      return;
    }

    res.writeHead(200, {
      "content-type": MIME_BY_EXT[ext] || "application/octet-stream",
      "cache-control": "no-store",
    });
    fs.createReadStream(resolved).pipe(res);
  });

  server.on("close", () => {
    for (const c of [...sseClients]) c.close();
    sseClients.clear();
  });

  return server;
}

export async function startDemoServer(opts = {}) {
  const server = createDemoServer(opts);
  const port = Number(opts.port || 0);
  await new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
  const addr = server.address();
  const origin = `http://127.0.0.1:${addr.port}`;
  return { server, origin, port: addr.port };
}
