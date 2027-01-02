// aifocus-git: Smart HTTP Git proxy backed by Cloudflare Artifacts.
//
// Exposed to the Pages project via the FABRIC_GIT service binding and routed at
// https://aifoc.us/_fabric/git/*. Public clients may clone/fetch; pushes require
// HTTP Basic auth matching env.GIT_PUSH_PASSWORD (constant-time SHA-256 check).

const GIT_PREFIX = "/_fabric/git/";
const DEFAULT_REPO_NAME = "aifocus";
const DEFAULT_BRANCH = "main";
const MAX_PUSH_BYTES = 95 * 1024 * 1024;
const OPEN_TIMEOUT_MS = 15_000;
const TOKEN_TTL_SECONDS = 300;
const FORWARD_HEADERS = [
  "accept",
  "content-type",
  "content-encoding",
  "git-protocol",
  "user-agent",
];

function plain(text, status = 200, extraHeaders = {}) {
  return new Response(text, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function unauthorized(message = "Git push requires a password") {
  return plain(message, 401, {
    "WWW-Authenticate": 'Basic realm="aifoc.us"',
  });
}

export function parseBasicPassword(authHeader) {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(String(authHeader || "").trim());
  if (!match) return null;
  try {
    const decoded = atob(match[1]);
    const colon = decoded.indexOf(":");
    if (colon === -1) return null;
    return decoded.slice(colon + 1);
  } catch {
    return null;
  }
}

async function sha256Bytes(text) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(String(text)),
  );
  return new Uint8Array(digest);
}

export async function verifyPushPassword(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || !expected) {
    return false;
  }
  const [a, b] = await Promise.all([sha256Bytes(given), sha256Bytes(expected)]);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Releases an RPC stub obtained from the ARTIFACTS binding. Real Workers RPC
// stubs expose Symbol.dispose() — the documented disposer that `using`
// declarations compile to (Workers RPC lifecycle docs) — while a named
// dispose() would just be forwarded to the receiver as an ordinary RPC call,
// so prefer Symbol.dispose and fall back to a named dispose() for plain test
// mocks. Same semantics as the root Worker's disposeRpcStub() in
// functions/_lib/rpc-dispose.js (gh#189); inlined here because workers/git
// deploys as a standalone Worker. Dropping a stub without releasing it makes
// the runtime log "An RPC stub was not disposed properly" (gh#198). Disposal
// is best-effort: failures never mask the caller's own result or error.
function disposeRpcStub(stub) {
  if (!stub) return;
  try {
    if (typeof stub[Symbol.dispose] === "function") {
      stub[Symbol.dispose]();
      return;
    }
    if (typeof stub.dispose === "function") stub.dispose();
  } catch {
    // The stub is being dropped either way.
  }
}

export async function openOrCreateRepo(env, repoName = DEFAULT_REPO_NAME, { sleepImpl = sleep } = {}) {
  const deadline = Date.now() + OPEN_TIMEOUT_MS;
  let created = false;
  let wait = 100;

  while (true) {
    try {
      return await env.ARTIFACTS.get(repoName);
    } catch (err) {
      const code = String(err?.code || "");
      if (code === "NOT_FOUND" && !created) {
        created = true;
        try {
          await env.ARTIFACTS.create(repoName, { setDefaultBranch: DEFAULT_BRANCH });
        } catch (createErr) {
          if (String(createErr?.code || "") !== "ALREADY_EXISTS") throw createErr;
        }
        continue;
      }
      if (/_IN_PROGRESS$/.test(code) && Date.now() < deadline) {
        await sleepImpl(wait);
        wait = Math.min(wait * 2, 2000);
        continue;
      }
      throw err;
    }
  }
}

export async function handleGitRequest(
  request,
  env,
  { fetchImpl = fetch, sleepImpl = sleep, ctx } = {},
) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(GIT_PREFIX)) {
    return plain("Not found", 404);
  }
  const gitPath = url.pathname.slice(GIT_PREFIX.length);
  const method = request.method.toUpperCase();

  let isWrite = false;
  if (gitPath === "info/refs") {
    if (method !== "GET") return plain("Method not allowed", 405, { Allow: "GET" });
    const service = url.searchParams.get("service");
    if (service === "git-receive-pack") isWrite = true;
    else if (service !== "git-upload-pack") return plain("Unsupported git service", 404);
  } else if (gitPath === "git-upload-pack") {
    if (method !== "POST") return plain("Method not allowed", 405, { Allow: "POST" });
  } else if (gitPath === "git-receive-pack") {
    if (method !== "POST") return plain("Method not allowed", 405, { Allow: "POST" });
    isWrite = true;
  } else {
    return plain("Not found", 404);
  }

  if (isWrite) {
    const contentLength = Number(request.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_PUSH_BYTES) {
      return plain("Push exceeds the 95 MiB limit", 413);
    }
  }

  if (!env?.ARTIFACTS || typeof env.ARTIFACTS.get !== "function") {
    return plain("Artifacts binding is not configured", 503);
  }

  if (isWrite) {
    const expected = String(env.GIT_PUSH_PASSWORD || "");
    if (!expected) {
      return plain("Git push password is not configured", 503);
    }
    const given = parseBasicPassword(request.headers.get("authorization"));
    if (!given || !(await verifyPushPassword(given, expected))) {
      return unauthorized();
    }
  }

  const repoName = String(env.REPO_NAME || DEFAULT_REPO_NAME).trim() || DEFAULT_REPO_NAME;
  // openOrCreateRepo hands back an RPC stub for the Artifacts repo. Dropping
  // it without releasing it logs "An RPC stub was not disposed properly"
  // (gh#198), so run the whole post-open body inside a try/finally that
  // revokes the token and releases the stub (disposeRpcStub above). The
  // git-upload-pack POST response can stream a packfile through the stub
  // after this handler returns, so on that path revoke+release are chained
  // onto the drained response body and deferred with ctx.waitUntil —
  // releasing when the handler returns could truncate an in-flight packfile.
  const repo = await openOrCreateRepo(env, repoName, { sleepImpl });
  let cleanupDeferred = false;
  let cleanup = () => disposeRpcStub(repo);
  try {
    const { remote } = await repo.info();
    const token = await repo.createToken(isWrite ? "write" : "read", TOKEN_TTL_SECONDS);
    // A synchronous throw from revokeToken must not skip disposal or mask the
    // handler's original error, so guard the invocation itself, not just the
    // returned promise; revocation is best-effort either way.
    const revokeToken = async () => {
      try {
        await repo.revokeToken?.(token.id ?? token.plaintext);
      } catch { /* revocation is best-effort */ }
    };
    cleanup = async () => {
      await revokeToken();
      disposeRpcStub(repo);
    };
    const password = String(token.plaintext || "").split("?expires=")[0];
    const headers = new Headers();
    for (const name of FORWARD_HEADERS) {
      if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    }
    headers.set("Authorization", `Basic ${btoa(`x:${password}`)}`);

    const targetUrl = `${String(remote).replace(/\/+$/, "")}/${gitPath}${url.search}`;
    const response = await fetchImpl(targetUrl, {
      method,
      headers,
      body: method === "POST" ? request.body : undefined,
    });

    const outHeaders = new Headers({
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    });
    const contentType = response.headers.get("content-type");
    if (contentType) outHeaders.set("Content-Type", contentType);

    if (!isWrite && gitPath === "git-upload-pack" && response.body) {
      const { readable, writable } = new TransformStream();
      // The packfile streams through the repo stub after this handler
      // returns; revoke+dispose run only once the body has been drained.
      const pipeDone = response.body.pipeTo(writable).finally(cleanup);
      cleanupDeferred = true;
      ctx?.waitUntil?.(pipeDone);
      return new Response(readable, { status: response.status, headers: outHeaders });
    }

    const body = await response.arrayBuffer();
    return new Response(body, { status: response.status, headers: outHeaders });
  } finally {
    if (!cleanupDeferred) await cleanup();
  }
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handleGitRequest(request, env, { ctx });
    } catch (err) {
      console.error("aifocus-git error:", err?.code ?? "", err?.message ?? err);
      return plain("Git mirror unavailable", 502);
    }
  },
};
