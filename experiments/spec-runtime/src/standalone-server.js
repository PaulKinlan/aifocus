import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const STANDALONE_APPS_DIR = path.resolve(__dirname, "../standalone-apps");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".spec": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
};

function resolveSafeStaticPath(rootDir, urlPathname) {
  const realRoot = fs.realpathSync(rootDir);
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname || "/");
  } catch {
    return null;
  }
  const rel = decoded.replace(/^\/+/, "");
  const candidate = path.resolve(realRoot, rel || "index.html");
  if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
    return null;
  }
  if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
    const idx = path.join(candidate, "index.html");
    if (fs.existsSync(idx)) {
      const realIdx = fs.realpathSync(idx);
      if (realIdx === realRoot || realIdx.startsWith(realRoot + path.sep)) {
        return realIdx;
      }
    }
    return null;
  }
  if (!fs.existsSync(candidate)) {
    return null;
  }
  const realFile = fs.realpathSync(candidate);
  if (!realFile.startsWith(realRoot + path.sep)) {
    return null;
  }
  const st = fs.statSync(realFile);
  return st.isFile() ? realFile : null;
}

export function createStandaloneServer({
  rootDir = STANDALONE_APPS_DIR,
  onRequest = null,
} = {}) {
  const server = http.createServer((req, res) => {
    const method = (req.method || "GET").toUpperCase();
    let urlObj;
    try {
      urlObj = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }

    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { "content-type": "text/plain; charset=utf-8", allow: "GET, HEAD" });
      res.end("Method Not Allowed");
      return;
    }

    if (onRequest) {
      try {
        onRequest(method, urlObj.pathname);
      } catch {}
    }

    // Redirect directory without trailing slash to trailing slash so relative ./specs/* URLs resolve inside app directory
    const cleanRel = urlObj.pathname.replace(/^\/+/, "");
    const rawCandidate = path.resolve(rootDir, cleanRel);
    if (
      urlObj.pathname !== "/" &&
      !urlObj.pathname.endsWith("/") &&
      rawCandidate.startsWith(path.resolve(rootDir) + path.sep) &&
      fs.existsSync(rawCandidate) &&
      fs.statSync(rawCandidate).isDirectory()
    ) {
      res.writeHead(302, { location: `${urlObj.pathname}/${urlObj.search || ""}` });
      res.end();
      return;
    }

    const filePath = resolveSafeStaticPath(rootDir, urlObj.pathname);
    if (!filePath) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      res.end("Not Found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const body = fs.readFileSync(filePath);
    res.writeHead(200, {
      "content-type": contentType,
      "content-length": String(body.length),
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
    });
    if (method === "HEAD") {
      res.end();
    } else {
      res.end(body);
    }
  });

  return server;
}

export async function startStandaloneServer({
  host = "127.0.0.1",
  port = 4173,
  rootDir = STANDALONE_APPS_DIR,
  onRequest = null,
} = {}) {
  const server = createStandaloneServer({ rootDir, onRequest });
  await new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once("error", onError);
    server.listen(port, host, () => {
      server.off("error", onError);
      resolve();
    });
  });
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const origin = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${actualPort}`;
  return {
    server,
    host,
    port: actualPort,
    origin,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function parseStandaloneCliArgs(argv = process.argv.slice(2), env = process.env) {
  let host = "127.0.0.1";
  let port = Number(env.PORT || "4173");
  for (const arg of argv) {
    if (arg.startsWith("--port=")) {
      port = Number(arg.slice("--port=".length));
    } else if (arg.startsWith("--host=")) {
      host = arg.slice("--host=".length);
    }
  }
  if (!Number.isFinite(port) || port < 0 || port > 65535) {
    port = 4173;
  }
  return { host, port };
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const { host, port } = parseStandaloneCliArgs();
  const started = await startStandaloneServer({ host, port });
  console.log(`Spec Runtime Standalone Apps static origin running at ${started.origin}/`);
  console.log("Notice: This origin serves plain static HTML/CSS/JS/spec files with zero /api/* endpoints.");
  console.log("");
  console.log("Launch Spec Runtime Chrome against this external origin:");
  console.log(
    `  node src/cli.js --mock --auto-grant --allow-host-synthesis --target-url=${started.origin}/ --allow-origin=${started.origin}`,
  );
  console.log("");
  console.log("Individual standalone app URLs:");
  console.log(`  - Pulse Cadence (Inline WebIDL):        ${started.origin}/pulse-cadence/`);
  console.log(`  - Quiet Breath (Inline Prose):          ${started.origin}/quiet-breath/`);
  console.log(`  - Lumen Folio (External SRI <link>):    ${started.origin}/lumen-folio/`);
  console.log(`  - Frame Governor (Lazy <link rel=spec>):${started.origin}/frame-governor/`);
  console.log(`  - Studio Deck (Zero-Spec window.api):   ${started.origin}/studio-deck/`);
  console.log("");
  console.log("5x5 Matrix variants (all 25 combinations across every app):");
  console.log("  /<app>/{webidl,prose,sri-link,lazy-spec,window-api}.html");

  const shutdown = async () => {
    await started.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
