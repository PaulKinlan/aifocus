import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_ARTIFACTS_DIR, listCachedArtifacts } from "./cache.js";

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

export function createDemoServer({
  demosDir = DEMOS_DIR,
  cacheDir = DEFAULT_ARTIFACTS_DIR,
  runtimeLog = [],
} = {}) {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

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
    const resolved = path.resolve(demosDir, relPath);
    if (!resolved.startsWith(path.resolve(demosDir) + path.sep) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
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
