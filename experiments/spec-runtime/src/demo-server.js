import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "parse5";
import { createActivityBus } from "./activity-bus.js";
import { DEFAULT_ARTIFACTS_DIR, listCachedArtifacts } from "./cache.js";
import { detectAvailableProviders, MODEL_CATALOG, resolveProvider } from "./llm-bridge.js";
import { TransportRouter } from "./transports/index.js";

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

export function createDemoServer({
  demosDir = DEMOS_DIR,
  cacheDir = DEFAULT_ARTIFACTS_DIR,
  runtimeLog = [],
  runtimeConfig = createDefaultRuntimeConfig(),
  router = new TransportRouter(),
  activityBus = createActivityBus(),
} = {}) {
  const sseClients = new Set();

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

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
      sendEvent("snapshot", activityBus.getSnapshot());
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
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const addr = server.address();
  const origin = `http://127.0.0.1:${addr.port}`;
  return { server, origin, port: addr.port };
}
