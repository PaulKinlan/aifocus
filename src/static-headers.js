// Parser and idempotent applier for Cloudflare `static/_headers` rules.
//
// In Cloudflare Workers with Static Assets and `run_worker_first = true`,
// `_headers` rules are bypassed for Worker-intercepted responses, including
// responses fetched through `env.ASSETS.fetch()`. During build,
// `tools/fabric-build.mjs` compiles `static/_headers` into
// `src/headers-rules.generated.js`, and `src/worker-core.js` applies matching
// rules to asset responses unless the edge has already attached them.

const APPEND_HEADERS = new Set([
  "content-security-policy",
  "permissions-policy",
]);

export function parseHeadersFile(text) {
  const rules = [];
  let current = null;
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^\s/.test(rawLine)) {
      if (!current) continue;
      const colon = trimmed.indexOf(":");
      if (colon <= 0) continue;
      const name = trimmed.slice(0, colon).trim();
      const value = trimmed.slice(colon + 1).trim();
      current.headers.push([name, value]);
    } else {
      current = { pattern: trimmed, headers: [] };
      rules.push(current);
    }
  }
  return rules.filter((r) => r.headers.length > 0);
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function matchHeaderPattern(pattern, pathname) {
  let p = String(pathname ?? "/");
  if (!p.startsWith("/")) p = `/${p}`;
  const pat = String(pattern ?? "");
  if (!pat) return false;
  if (pat === "/*") return true;
  const regexStr =
    "^" +
    pat
      .split("*")
      .map((part) => escapeRegex(part))
      .join(".*") +
    "$";
  return new RegExp(regexStr).test(p);
}

export function applyStaticHeaders(pathname, response, rules = []) {
  if (!response || !Array.isArray(rules) || rules.length === 0) return response;
  if (response.status === 101 || response.webSocket) return response;
  // Idempotency guard: if the asset layer already applied `_headers`, leave
  // the response untouched so CSP / Permissions-Policy are never doubled.
  if (response.headers.get("Strict-Transport-Security")) return response;

  let matched = false;
  let headers = null;
  for (const rule of rules) {
    if (!matchHeaderPattern(rule.pattern, pathname)) continue;
    if (!matched) {
      headers = new Headers(response.headers);
      matched = true;
    }
    for (const [name, value] of rule.headers) {
      if (name.startsWith("!")) {
        headers.delete(name.slice(1).trim());
      } else if (APPEND_HEADERS.has(name.toLowerCase())) {
        headers.append(name, value);
      } else {
        headers.set(name, value);
      }
    }
  }

  if (!matched) return response;
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
