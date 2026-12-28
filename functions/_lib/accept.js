// Accept header parsing and content negotiation (RFC 9110 section 12.5.1),
// shared by the site middleware and the Fabric endpoints.

export const MARKDOWN_TYPES = new Set(["text/markdown", "text/x-markdown", "application/markdown"]);
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);

const MATCHES = {
  json: (type) => type === "application/json" || type.endsWith("+json") || type === "text/json",
  markdown: (type) => MARKDOWN_TYPES.has(type),
  html: (type) => HTML_TYPES.has(type),
  text: (type) => type === "text/plain",
};

// Entries of an Accept header, highest quality first; equal qualities keep
// the order in which the client listed them.
export function parseAccept(header) {
  if (!header) return [];
  return header
    .split(",")
    .map((part) => {
      const [type, ...params] = part.trim().split(";").map((s) => s.trim());
      let q = 1;
      for (const p of params) {
        const [k, v] = p.split("=").map((s) => s.trim());
        if (k.toLowerCase() === "q") {
          const parsed = parseFloat(v);
          if (!Number.isNaN(parsed)) q = parsed;
        }
      }
      return { type: type.toLowerCase(), q };
    })
    .filter((e) => e.type)
    .sort((a, b) => b.q - a.q);
}

// The highest quality the client gave `kind` by name, or 0 when it is not
// listed or is refused with q=0. Wildcards do not count: `*/*` does not ask
// for any one representation.
export function explicitQuality(header, kind) {
  const entry = parseAccept(header).find(({ type }) => MATCHES[kind](type));
  return entry && entry.q > 0 ? entry.q : 0;
}

// Choose from `offered` ("json", "markdown", "html", "text") the one the
// client ranks highest. JSON wins a tie, because API clients often list it
// beside a browser-like default; other ties go to the type listed first.
// Returns null when the client names none of them, and the caller sends its
// default.
export function negotiate(request, offered) {
  const entries = parseAccept(request?.headers?.get("Accept")).filter(({ q }) => q > 0);
  let best = null;
  for (const { type, q } of entries) {
    const kind = offered.find((name) => MATCHES[name](type));
    if (!kind) continue;
    if (!best) best = { kind, q };
    else if (q === best.q && kind === "json") best = { kind, q };
  }
  return best?.kind ?? null;
}
