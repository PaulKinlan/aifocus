// Content negotiation middleware for Cloudflare Pages.
//
// - When a client requests a page with `Accept: text/markdown` (or a higher
//   q-value for markdown than html), serve the Hugo-built `index.md` sibling
//   and advertise an estimated token count via `x-markdown-tokens`.
// - When a `.md` file is requested directly, tag the response with the same
//   headers so agents can discover it.
// - Always append `Vary: Accept` so caches don't cross-contaminate variants.

const MARKDOWN_TYPES = new Set([
  "text/markdown",
  "text/x-markdown",
  "application/markdown",
]);

import { applySecurityHeaders } from "./_lib/headers.js";
import { subscribedCookie } from "./_lib/auth.js";
import {
  fabricHrefForPath,
  handleFabricRequest,
  parseFabricRoute,
} from "./_lib/fabric/router.js";

import { handleSuggestRequest, parseSuggestRoute } from "./_lib/fabric/suggest.js";

// Top-level paths that are not post or tutorial content roots and must never
// trigger markdown negotiation.
//
// Source of truth:
// 1. Content utility pages: every standalone page in content/*.md (account, admin, ask, search, stats)
// 2. Hugo sections and taxonomies: posts (archive), labs (experiments), authors (taxonomy), categories, tags, training, tutorials
// 3. Cloudflare Pages Functions routes: api (functions/api/), og (functions/og/), functions
// 4. Static assets and demo directories: data (static/data/), images (static/images/),
//    where-prompts-run-demo (static/where-prompts-run-demo/), css, js, fonts, static
// 5. Root page: ""
//
// Enforced by tests/middleware.test.mjs ("RESERVED_ROOTS covers every reserved route across content, static, functions, and output")
// which dynamically scans content/, static/, functions/, and output to guarantee
// no newly added top-level utility page, asset folder, or function route drifts from this list.
const RESERVED_ROOTS = new Set([
  "",
  "account",
  "admin",
  "ap",
  "api",
  "ask",
  "authors",
  "browser-changes",
  "categories",
  "css",
  "data",
  "fonts",
  "follow",
  "functions",
  "images",
  "js",
  "labs",
  "oauth",
  "og",
  "posts",
  "search",
  "static",
  "stats",
  "tags",
  "training",
  "tutorials",
  "where-prompts-run-demo",
  "xrpc",
]);

// Section index pages that expose a Hugo-built index.md for Accept: text/markdown
// while staying in RESERVED_ROOTS for single-segment post permalink checks.
const MARKDOWN_SECTIONS = new Set([
  "/posts/",
  "/stats/",
  "/browser-changes/",
  "/labs/",
]);

// Rough heuristic matching Cloudflare's own "Markdown for Agents" behaviour:
// ~4 characters per token for typical English prose. Good enough for clients
// that want to budget context windows; not a substitute for a real tokenizer.
function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

function parseAccept(header) {
  if (!header) return [];
  return header
    .split(",")
    .map((part) => {
      const [type, ...params] = part.trim().split(";").map((s) => s.trim());
      let q = 1;
      for (const p of params) {
        const [k, v] = p.split("=");
        if (k === "q") {
          const parsed = parseFloat(v);
          if (!Number.isNaN(parsed)) q = parsed;
        }
      }
      return { type: type.toLowerCase(), q };
    })
    .filter((e) => e.type)
    .sort((a, b) => b.q - a.q);
}

function prefersMarkdown(header) {
  const entries = parseAccept(header);
  if (entries.length === 0) return false;
  let markdownQ = -1;
  let htmlQ = -1;
  for (const { type, q } of entries) {
    if (MARKDOWN_TYPES.has(type) && q > markdownQ) markdownQ = q;
    if ((type === "text/html" || type === "application/xhtml+xml") && q > htmlQ) {
      htmlQ = q;
    }
  }
  if (markdownQ < 0) return false;
  // Require markdown to be explicitly requested with a q-value strictly greater
  // than html so that ordinary browsers (which send `*/*` or html-first) keep
  // getting html.
  return markdownQ > htmlQ;
}

// Defense-in-depth path safety guard.
// Note on URL canonicalization: WHATWG Request parsing canonicalizes standard
// dot-segments (/../) and slashes before request reaches Cloudflare Pages
// middleware; canonicalized requests remain strictly bounded by isValidContentPath.
// isUnsafePath operates on post-Request-normalization input as defense-in-depth,
// explicitly rejecting encoded traversal (%2e%2e, %2e.), raw or encoded
// backslashes (\, %5c), encoded slashes (%2f), nested encodings, and control characters.
function isUnsafePath(rawUrl, pathname) {
  let urlObj;
  try {
    urlObj = new URL(rawUrl);
  } catch {
    return true;
  }

  // Extract path portion from the raw URL before URL parser normalization
  const hostIdx = rawUrl.indexOf(urlObj.host);
  const pathAndSearch = hostIdx !== -1 ? rawUrl.slice(hostIdx + urlObj.host.length) : rawUrl;
  const rawPath = pathAndSearch.split("?")[0].split("#")[0];

  // 1. Raw path check for backslash or encoded traversal/slashes
  if (/\\|%5[cC]/i.test(rawPath) || /\.\.|\/\.\/|%(?:2[eE]|2[fF])/i.test(rawPath)) {
    return true;
  }

  // 2. Parsed pathname check
  if (/\\|%5[cC]/i.test(pathname) || /\.\.|\/\.\/|%(?:2[eE]|2[fF])/i.test(pathname)) {
    return true;
  }

  // 3. Iterative decode to catch nested percent-encoding (e.g. %252e%252e)
  let decoded = pathname;
  let iterations = 0;
  while (decoded.includes("%")) {
    if (++iterations > 5) return true; // runaway / deeply nested encoding
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      return true; // malformed encoding
    }
  }

  // 4. Decoded check for traversal, backslashes, or control characters
  if (/\.\.|\/\.\/|\\|[\x00-\x1f\x7f]/.test(decoded)) {
    return true;
  }

  return false;
}

// Normalize path: collapse consecutive slashes and ensure leading slash.
function normalizePath(pathname) {
  let normalized = pathname.replace(/\/+/g, "/");
  if (!normalized.startsWith("/")) {
    normalized = "/" + normalized;
  }
  return normalized;
}

// Restrict markdown negotiation to expected published content roots:
// 1. Single-segment post slug: /:slug/ (or /:slug)
// 2. Posts section slug: /posts/:slug/
// 3. Tutorials / training / labs section slug: /training/:slug/, /tutorials/:slug/, or /labs/:slug/
function isValidContentPath(normalizedPath) {
  const trimmed = normalizedPath.replace(/^\/+|\/+$/g, "");
  if (!trimmed) return false;

  const segments = trimmed.split("/");

  // 1. Root-level post slug: /:slug/
  if (segments.length === 1) {
    const slug = segments[0];
    if (RESERVED_ROOTS.has(slug.toLowerCase())) return false;
    if (slug.startsWith(".") || slug.startsWith("_")) return false;
    return /^[a-z0-9][a-z0-9-]*$/i.test(slug);
  }

  // 2. Posts section: /posts/:slug/
  if (segments.length === 2 && segments[0].toLowerCase() === "posts") {
    const slug = segments[1];
    if (slug.startsWith(".") || slug.startsWith("_")) return false;
    return /^[a-z0-9][a-z0-9-]*$/i.test(slug);
  }

  // 3. Multi-segment content sections: /training/:slug, /tutorials/:slug, /labs/:slug, /stats/:slug, /browser-changes/:slug
  const section = segments[0].toLowerCase();
  if (
    (section === "training" ||
      section === "tutorials" ||
      section === "labs" ||
      section === "stats" ||
      section === "browser-changes") &&
    segments.length >= 2
  ) {
    for (let i = 1; i < segments.length; i++) {
      const seg = segments[i];
      if (!seg || seg.startsWith(".") || seg.startsWith("_")) return false;
      if (!/^[a-z0-9][a-z0-9-]*$/i.test(seg)) return false;
    }
    return true;
  }

  return false;
}

// Essays are the only published pages one segment deep that aren't reserved.
function isEssayPath(pathname) {
  return isValidContentPath(pathname) && pathname.split("/").filter(Boolean).length === 1;
}

function suggestLink(pathname) {
  return `<${pathname.replace(/\/$/, "")}/api/suggest>; rel="suggest"`;
}

function isMarkdownNegotiablePath(normalizedPath) {
  if (isValidContentPath(normalizedPath)) return true;
  const withSlash = normalizedPath.endsWith("/") ? normalizedPath : `${normalizedPath}/`;
  return MARKDOWN_SECTIONS.has(withSlash.toLowerCase());
}

function markdownSiblingPath(pathname) {
  if (pathname.endsWith(".md")) return pathname;
  if (pathname.endsWith("/")) return pathname + "index.md";
  return pathname + "/index.md";
}

function appendVaryAccept(headers) {
  const vary = headers.get("Vary");
  if (!vary) {
    headers.set("Vary", "Accept");
  } else if (!vary.split(",").map((s) => s.trim().toLowerCase()).includes("accept")) {
    headers.set("Vary", `${vary}, Accept`);
  }
}

async function decorateMarkdown(response, pathname = "/") {
  if (!response.ok) return response;
  // Read body as text so any transport-level encoding is resolved before we
  // re-serve it; then strip encoding/length headers that no longer apply.
  const text = await response.text();
  const headers = new Headers(response.headers);
  headers.set("Content-Type", "text/markdown; charset=utf-8");
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.set("x-markdown-tokens", String(estimateTokens(text)));
  appendVaryAccept(headers);
  const existingLink = headers.get("Link") || "";
  if (!existingLink.includes('rel="fabric"')) {
    headers.append("Link", `<${fabricHrefForPath(pathname)}>; rel="fabric"`);
  }
  if (isEssayPath(pathname)) headers.append("Link", suggestLink(pathname));
  // The middleware constructs this response in code, so the edge treats it as
  // a Function response and never applies static/_headers to it; the baseline
  // security set has to come from code (aifocus-w9gv).
  return applySecurityHeaders(new Response(text, {
    status: response.status,
    statusText: response.statusText,
    headers,
  }));
}

// The Hugo home.latest.txt output uses the same published posts/date order as home.json.
// Accept only a local post permalink, never an external URL or a section root.
function isValidLatestPostPath(path) {
  return /^\/(?:posts\/)?[a-z0-9][a-z0-9-]*\/$/i.test(path) &&
    isValidContentPath(path);
}

export async function onRequest(context) {
  const { request, next, env } = context;
  if ((request.headers.get("upgrade") || "").toLowerCase() === "websocket") {
    return next();
  }
  const url = new URL(request.url);
  if (parseFabricRoute(url.pathname)) {
    return handleFabricRequest(context);
  }
  const suggestPage = parseSuggestRoute(url.pathname);
  if (suggestPage && isEssayPath(suggestPage)) {
    return handleSuggestRequest({
      request,
      env,
      waitUntil: typeof context.waitUntil === "function" ? (work) => context.waitUntil(work) : undefined,
    });
  }
  const method = request.method.toUpperCase();
  const isSubscribedReturn =
    (method === "GET" || method === "HEAD") && url.searchParams.get("subscribed") === "1";

  if (url.pathname === "/" && (method === "GET" || method === "HEAD") && env?.ASSETS) {
    try {
      const assetUrl = new URL("/latest-post.txt", url.origin);
      const latest = await env.ASSETS.fetch(new Request(assetUrl));
      if (latest.ok) {
        const path = (await latest.text()).trim();
        if (isValidLatestPostPath(path)) {
          const destination = new URL(path, url.origin);
          destination.search = url.search;
          const headers = { Location: destination.href, "Cache-Control": "no-store" };
          if (isSubscribedReturn) headers["Set-Cookie"] = subscribedCookie();
          return applySecurityHeaders(new Response(null, {
            status: 302,
            headers,
          }));
        }
      }
    } catch {
      // Missing/unreadable build asset: keep serving the existing homepage.
    }
  }

  // Direct `.md` request — serve as markdown with token count if path is safe.
  // Eligibility here is deliberate and broader than page negotiation: any
  // PUBLISHED .md is served decorated - `static/` ships .md artifacts such as
  // /sandbox-summary.md - while RESERVED_ROOTS and isValidContentPath govern
  // which PAGE paths negotiate a markdown sibling. The only two refusals are an
  // unsafe raw path and a non-OK upstream (decorateMarkdown returns those
  // untouched), so no error response is ever relabelled as markdown.
  if (url.pathname.endsWith(".md")) {
    const response = await next();
    if (!isUnsafePath(request.url, url.pathname)) {
      return decorateMarkdown(response, url.pathname);
    }
    return response;
  }

  // Only consider GET/HEAD and only for paths that look like pages (trailing
  // slash or extensionless). Leave static assets alone.
  const looksLikePage =
    url.pathname.endsWith("/") || !/\.[a-z0-9]+$/i.test(url.pathname);

  if (
    (method === "GET" || method === "HEAD") &&
    looksLikePage &&
    prefersMarkdown(request.headers.get("accept")) &&
    !isUnsafePath(request.url, url.pathname)
  ) {
    const normalized = normalizePath(url.pathname);
    if (isMarkdownNegotiablePath(normalized)) {
      const mdUrl = new URL(url);
      mdUrl.pathname = markdownSiblingPath(normalized);
      const assetRequest = new Request(mdUrl.toString(), {
        method,
        headers: request.headers,
      });
      // On Cloudflare Pages the static asset binding is exposed as env.ASSETS.
      // With no binding there is nothing to consult, so fall through to the
      // HTML response: self-fetching here would re-enter this same handler,
      // and with ASSETS still absent every hop would spawn another subrequest
      // until Cloudflare's cap turned an optional enhancement into an error
      // page (aifocus-zcy). A binding that throws is the same story - the HTML
      // fallback is one line below, so a transient failure must not 500. The
      // decorateMarkdown call stays inside the try because its response.text()
      // read rejects when a 200 response's body stream errors mid-read - the
      // same failure class with a narrower trigger (aifocus-buif).
      const fetcher = env && env.ASSETS ? env.ASSETS : null;
      if (fetcher) {
        try {
          const mdResponse = await fetcher.fetch(assetRequest);
          if (mdResponse?.ok) return await decorateMarkdown(mdResponse, normalized);
        } catch {
          // Transient binding failure or errored body stream: serve the HTML.
        }
      }
      // Fall through to the HTML response if no markdown variant exists.
    }
  }

  const response = await next();
  if (response.status === 101 || response.webSocket) return response;
  const headers = new Headers(response.headers);
  appendVaryAccept(headers);
  if (headers.get("Content-Type")?.toLowerCase().startsWith("text/html")) {
    const fabricHref = fabricHrefForPath(url.pathname);
    const existingLink = headers.get("Link") || "";
    if (!existingLink.includes('rel="fabric"')) {
      headers.append("Link", `<${fabricHref}>; rel="fabric"`);
    }
    if (response.ok && isEssayPath(url.pathname)) {
      headers.append("Link", suggestLink(url.pathname));
    }
  }
  if (isSubscribedReturn) headers.append("Set-Cookie", subscribedCookie());
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export {
  MARKDOWN_TYPES,
  MARKDOWN_SECTIONS,
  RESERVED_ROOTS,
  estimateTokens,
  parseAccept,
  prefersMarkdown,
  isUnsafePath,
  normalizePath,
  isValidContentPath,
  isMarkdownNegotiablePath,
  markdownSiblingPath,
  decorateMarkdown,
  isValidLatestPostPath,
};
