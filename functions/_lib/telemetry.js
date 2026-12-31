// Records what the site's own code sees, in Workers Analytics Engine (binding
// TELEMETRY, dataset aifocus_events). Cloudflare already counts every request
// by path and status; it does not keep Pages Functions logs, and it cannot see
// what an agent asked for or what a browser reported. docs/observability.md has
// the columns, the queries and the daily report that reads them.
//
// Writing never delays or fails a request: writeDataPoint() is not awaited, and
// without the binding (local runs, tests) nothing is recorded.
//
// Nothing here stores an IP address, a full user agent, a query string or the
// text of a message. Inbox threads and pull request status pages are readable
// by anyone who has their id, so ids are replaced in every recorded path.

const DYNAMIC = /^\/(?:api|xrpc|ap|oauth|og|admin\/atproto|\.well-known)(?:\/|$)|\/_fabric(?:\/|$)|\/api\/suggest\/?$/;
const REPORTS_PATH = "/api/reports";

const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi;
// Long runs that mix capitals and digits, long hex, and known key prefixes. A
// long essay slug has neither, so it stays readable.
const TOKEN = /\b(?=[\w-]*\d)(?=[\w-]*[A-Z])[\w-]{32,}|\b[0-9a-f]{32,}\b|\b(?:gh[a-z]|sk|xox[a-z])[_-][\w-]+/g;

const clip = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

// Text that may hold something private: URL queries, credentials, addresses.
export function redact(value, max = 400) {
  return clip(value, max * 4)
    .replace(/\?[^\s"')]*/g, "?…")
    .replace(/\bbearer\s+[^\s"',}]+/gi, "bearer …")
    .replace(/(token|secret|password|\bkey|\bcode)(["']?\s*=\s*["']?)[^\s"',}]+/gi, "$1$2…")
    .replace(/(token|secret|password)(["']?\s*:\s*["']?)[^\s"',}]+/gi, "$1$2…")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "…@…")
    .replace(UUID, ":id")
    .replace(TOKEN, "…")
    .slice(0, max);
}

// A path with its variable parts replaced, so that calls to one endpoint group.
export function routeOf(pathname) {
  return clip(pathname, 1000)
    .replace(/(\/_fabric\/(?:source|data)\/[^/]+)\/.+$/, "$1/:path")
    .replace(/(\/_fabric\/source)\/(?!live(?:\/|$))[^/]+/, "$1/:version")
    .replace(UUID, ":id")
    .replace(TOKEN, ":id")
    .replace(/\/\d+(?=\/|$)/g, "/:n")
    .slice(0, 160);
}

// Who is calling, as one short name. Agents and crawlers often carry a browser
// user agent with their own name inside it, so names are looked for first.
const NAMED = /(ChatGPT-User|OAI-SearchBot|GPTBot|Claude-User|Claude-SearchBot|ClaudeBot|Claude-Code|Perplexity-User|PerplexityBot|Google-Extended|GoogleOther|Googlebot|bingbot|Applebot|meta-[a-z]+|facebookexternalhit|Bytespider|Baiduspider[a-z-]*|[\w-]*(?:bot|crawler|spider|scan|agent)\b)/i;
export function clientOf(userAgent) {
  const ua = clip(userAgent, 500);
  if (!ua) return "none";
  const named = NAMED.exec(ua)?.[1];
  if (named) return named.slice(0, 40);
  if (/^Mozilla\//.test(ua)) return "browser";
  return ua.split(/[/\s(]/)[0].slice(0, 40) || "other";
}

// One row. The columns are fixed: change them here and in docs/observability.md.
export function record(env, kind, { host, route, method, client, name, outcome, detail, status, ms, count } = {}) {
  const dataset = env?.TELEMETRY;
  if (typeof dataset?.writeDataPoint !== "function") return;
  try {
    dataset.writeDataPoint({
      indexes: [kind],
      blobs: [
        kind,
        clip(host, 100),
        clip(route, 160),
        clip(method, 10),
        clip(client, 40),
        clip(name, 120),
        clip(outcome, 60),
        clip(detail, 600),
      ],
      doubles: [Number(status) || 0, Number(ms) || 0, Number(count) || 1],
    });
  } catch {
    // Losing a row must not lose the response.
  }
}

// What an agent did: a message, a tool call, a proposed change.
export function recordAgent(env, request, fields) {
  record(env, "agent", {
    host: new URL(request.url).host,
    route: routeOf(new URL(request.url).pathname),
    method: request.method,
    client: clientOf(request.headers.get("User-Agent")),
    ...fields,
  });
}

const describe = (value) => {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

// Most failures are caught where they happen and written to the console, which
// Pages does not keep. Errors, warnings and the structured events that some
// modules log are copied here as well.
let sink = null;
let captured = false;
export function captureConsole(env, target = console) {
  if (typeof env?.TELEMETRY?.writeDataPoint !== "function") return;
  sink = env;
  if (captured) return;
  captured = true;
  for (const level of ["error", "warn"]) {
    const original = target[level].bind(target);
    target[level] = (...args) => {
      original(...args);
      const text = redact(args.map(describe).join(" "));
      record(sink, "log", { name: text.split(/[:(]/)[0], outcome: level, detail: text });
    };
  }
  const log = target.log.bind(target);
  target.log = (...args) => {
    log(...args);
    if (args.length !== 1 || typeof args[0] !== "string" || !args[0].startsWith("{")) return;
    try {
      const { at, src, event, ...data } = JSON.parse(args[0]);
      if (event) record(sink, "event", { name: at ?? src, outcome: event, detail: redact(JSON.stringify(data)) });
    } catch {
      // Not a structured event.
    }
  };
}

// Plugin for functions/_middleware.js. It goes first, so that it sees the
// response that leaves the site and anything thrown on the way.
export const telemetry = () => async (request, { env, url }, next) => {
  captureConsole(env);
  const started = Date.now();
  const base = () => ({
    host: url.host,
    route: routeOf(url.pathname),
    method: request.method,
    client: clientOf(request.headers.get("User-Agent")),
    ms: Date.now() - started,
  });
  try {
    const response = await next();
    const markdown = response.headers.has("x-markdown-tokens");
    if (url.pathname !== REPORTS_PATH && (markdown || response.status >= 500 || DYNAMIC.test(url.pathname))) {
      // An OG card's X-Og-Card value says whether it came from storage or was
      // rendered, which is the only OG path that may call a model (gh#181).
      const card = url.pathname.startsWith("/og/") ? response.headers.get("X-Og-Card") : null;
      record(env, "request", { ...base(), status: response.status, name: markdown ? "markdown" : card ?? "" });
    }
    return response;
  } catch (err) {
    const frame = String(err?.stack ?? "").split("\n").find((line) => /^\s+at /.test(line)) ?? "";
    record(env, "log", {
      ...base(),
      status: 500,
      name: clip(err?.name || "Error", 60),
      outcome: "exception",
      detail: redact(`${describe(err)} ${frame}`),
    });
    throw err;
  }
};
