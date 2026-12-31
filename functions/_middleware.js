// Content negotiation middleware for Cloudflare Pages.
//
// - When a client requests a page with `Accept: text/markdown` (or a higher
//   q-value for markdown than html), serve the Hugo-built `index.md` sibling
//   and advertise an estimated token count via `x-markdown-tokens`.
// - When a `.md` file is requested directly, tag the response with the same
//   headers so agents can discover it.
// - Always append `Vary: Accept` so caches don't cross-contaminate variants.

import { MARKDOWN_TYPES, explicitQuality, parseAccept } from "./_lib/accept.js";
import { applySecurityHeaders } from "./_lib/headers.js";
import { subscribedCookie } from "./_lib/auth.js";
import { isDraftPath } from "./_lib/drafts.js";
import { fabric, suggestedEdits } from "./_lib/fabric/plugin.js";
import { compose } from "./_lib/plugins.js";
import { record, redact, telemetry } from "./_lib/telemetry.js";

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
  "assets",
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

// Markdown must be asked for by name, with a quality strictly greater than
// HTML's, so ordinary browsers (which send `*/*` or list HTML first) keep
// getting HTML. A type refused with q=0 has quality 0 and never wins.
function prefersMarkdown(header) {
  return explicitQuality(header, "markdown") > explicitQuality(header, "html");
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

// Essays are the only published (or built draft) pages one segment deep that aren't reserved.
function isEssayPath(pathname) {
  return isValidContentPath(pathname) && pathname.split("/").filter(Boolean).length === 1;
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

async function decorateMarkdown(response, { isDraft = false } = {}) {
  if (!response.ok) return response;
  // Read body as text so any transport-level encoding is resolved before we
  // re-serve it; then strip encoding/length headers that no longer apply.
  const text = await response.text();
  const headers = new Headers(response.headers);
  headers.set("Content-Type", "text/markdown; charset=utf-8");
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.set("x-markdown-tokens", String(estimateTokens(text)));
  if (isDraft) {
    headers.set("X-Robots-Tag", "noindex, nofollow");
    headers.set("Cache-Control", "no-store");
  }
  appendVaryAccept(headers);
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

const isRead = (request) => request.method === "GET" || request.method === "HEAD";

// The newsletter provider returns readers with ?subscribed=1.
const isSubscribedReturn = (request, url) =>
  isRead(request) && url.searchParams.get("subscribed") === "1";

// "/" redirects to the newest essay.
const latestEssay = () => async (request, { env, url }, next) => {
  if (url.pathname === "/" && isRead(request) && env?.ASSETS) {
    try {
      const assetUrl = new URL("/latest-post.txt", url.origin);
      const latest = await env.ASSETS.fetch(new Request(assetUrl));
      if (latest.ok) {
        const path = (await latest.text()).trim();
        if (isValidLatestPostPath(path)) {
          const destination = new URL(path, url.origin);
          destination.search = url.search;
          const headers = { Location: destination.href, "Cache-Control": "no-store" };
          if (isSubscribedReturn(request, url)) headers["Set-Cookie"] = subscribedCookie();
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
  return next();
};

// Serves a page's Markdown version, at its own address or by Accept.
const markdownPages = () => async (request, { env, url }, next) => {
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
      const isDraft = response.ok ? await isDraftPath(env, url.origin, url.pathname) : false;
      return decorateMarkdown(response, { isDraft });
    }
    return response;
  }

  // Only consider GET/HEAD and only for paths that look like pages (trailing
  // slash or extensionless). Leave static assets alone.
  const looksLikePage =
    url.pathname.endsWith("/") || !/\.[a-z0-9]+$/i.test(url.pathname);

  if (
    isRead(request) &&
    looksLikePage &&
    prefersMarkdown(request.headers.get("accept")) &&
    !isUnsafePath(request.url, url.pathname)
  ) {
    const normalized = normalizePath(url.pathname);
    if (isMarkdownNegotiablePath(normalized)) {
      const mdUrl = new URL(url);
      mdUrl.pathname = markdownSiblingPath(normalized);
      const assetRequest = new Request(mdUrl.toString(), {
        method: request.method,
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
          if (mdResponse?.ok) {
            const isDraft = await isDraftPath(env, url.origin, normalized);
            return await decorateMarkdown(mdResponse, { isDraft });
          }
        } catch {
          // Transient binding failure or errored body stream: serve the HTML.
        }
      }
      // Fall through to the HTML response if no markdown variant exists.
    }
  }

  return next();
};

async function hasApprovedMarginNotes(env, postKey) {
  const db = env?.READER_DB;
  if (!db || typeof db.prepare !== "function") return false;
  try {
    const row = await db
      .prepare("SELECT 1 AS ok FROM annotations WHERE post = ? AND status = 'approved' AND type = 'note' LIMIT 1")
      .bind(postKey)
      .first();
    return Boolean(row);
  } catch {
    return false;
  }
}

async function markMarginNotesHtml(response, headers) {
  const base = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
  if (typeof HTMLRewriter === "function") {
    return new HTMLRewriter()
      .on("div.e-content", {
        element(el) {
          const cls = el.getAttribute("class") || "";
          if (!/\breader-has-margin-notes\b/.test(cls)) {
            el.setAttribute("class", `${cls} reader-has-margin-notes`.trim());
          }
        },
      })
      .transform(base);
  }
  const html = await base.text();
  const nextHeaders = new Headers(headers);
  nextHeaders.delete("content-encoding");
  nextHeaders.delete("content-length");
  const updated = html.replace(
    /<div(\s+[^>]*?)class=(?:"([^"]*\be-content\b[^"]*)"|(e-content))(?=[\s>])/i,
    (match, attrs, quoted, bare) => {
      const cls = quoted ?? bare ?? "";
      if (/\breader-has-margin-notes\b/.test(cls)) return match;
      return `<div${attrs}class="${cls} reader-has-margin-notes"`;
    },
  );
  return new Response(updated, {
    status: response.status,
    statusText: response.statusText,
    headers: nextHeaders,
  });
}

const pageHeaders = () => async (request, { env, url }, next) => {
  const response = await next();
  if (response.status === 101 || response.webSocket) return response;
  const headers = new Headers(response.headers);
  appendVaryAccept(headers);
  const normalized = normalizePath(url.pathname);
  const isEssay = response.ok && isEssayPath(normalized);
  if (isEssay) {
    if (await isDraftPath(env, url.origin, url.pathname)) {
      headers.set("X-Robots-Tag", "noindex, nofollow");
      headers.set("Cache-Control", "no-store");
    }
  }
  if (isSubscribedReturn(request, url)) headers.append("Set-Cookie", subscribedCookie());
  const contentType = (headers.get("content-type") || "").toLowerCase();
  if (isEssay && request.method === "GET" && contentType.includes("text/html")) {
    const postKey = normalized.endsWith("/") ? normalized : `${normalized}/`;
    if (await hasApprovedMarginNotes(env, postKey)) {
      return markMarginNotesHtml(response, headers);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

// In order, outermost first. See _lib/plugins.js for how to write one.
const plugins = [
  telemetry(),
  suggestedEdits({ isEssay: isEssayPath }),
  fabric(),
  latestEssay(),
  markdownPages(),
  pageHeaders(),
];

// The rest of the site: Pages Functions and static files.
const site = (request, { pages }) =>
  request === pages.request ? pages.next() : pages.next(request);

const handle = compose([...plugins, site]);

export async function onRequest(pages) {
  const { request, env } = pages;
  if ((request.headers.get("upgrade") || "").toLowerCase() === "websocket") {
    // WebSocket upgrades skip the plugin chain, so nothing below wraps them.
    // A rejection here must still end as a response — while it escapes, the
    // Pages run has no answer at all, which Cloudflare records as internalError
    // with no 5xx row and no telemetry row (the suspected shape of gh#180).
    // The safety net covers only failures before next() answers: once the 101
    // leaves, an established tunnel ending later is out of this code's hands.
    try {
      return await pages.next();
    } catch (err) {
      record(env, "log", {
        name: String(err?.name || "Error").slice(0, 60),
        outcome: "exception",
        detail: redact(String(err?.message ?? err), 600),
      });
      return new Response(null, { status: 503, headers: { "retry-after": "30", "cache-control": "no-store" } });
    }
  }
  const url = new URL(request.url);
  return handle(request, {
    env,
    url,
    path: url.pathname,
    waitUntil:
      typeof pages.waitUntil === "function" ? (work) => pages.waitUntil(work) : undefined,
    pages,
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
