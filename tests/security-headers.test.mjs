// Regression guard for aifocus-w9gv: Cloudflare Pages applies static/_headers
// only to static asset responses, never to Function-generated ones (verified
// against production 2026-11-08: a static 404 carried the full set while GET
// /api/auth/me, a Function 200, carried only what json() set). The baseline
// security set is therefore applied in code via functions/_lib/headers.js.
//
// Two failure shapes this file exists to catch:
//   1. a Function response path constructed without the baseline set; and
//   2. drift between the code-side set and the /* block of static/_headers,
//      which still covers static responses - the two must not diverge, or the
//      same origin would enforce different policy depending on which layer
//      happened to answer.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SECURITY_HEADERS, applySecurityHeaders } from "../functions/_lib/headers.js";
import { json } from "../functions/_lib/reader.js";
import { redirect } from "../functions/_lib/auth.js";
import { onRequest } from "../functions/_middleware.js";
import { attr, adminScriptViolation } from "./helpers/admin-script-guard.mjs";

const BASELINE_NAMES = Object.keys(SECURITY_HEADERS);

function assertBaseline(res, label) {
  for (const name of BASELINE_NAMES) {
    assert.equal(res.headers.get(name), SECURITY_HEADERS[name], `${label}: missing or wrong ${name}`);
  }
}

test("json(): every response carries the baseline security set, and extraHeaders still wins", () => {
  const res = json({ ok: true });
  assertBaseline(res, "json()");
  assert.equal(res.headers.get("Content-Type"), "application/json; charset=utf-8");
  assert.equal(res.headers.get("Cache-Control"), "no-store");

  const custom = json({ ok: true }, 429, { "Cache-Control": "private" });
  assert.equal(custom.status, 429);
  assert.equal(custom.headers.get("Cache-Control"), "private");
  assertBaseline(custom, "json(extra)");
});

test("redirect(): OAuth and session redirects carry the baseline set without losing Set-Cookie", () => {
  const res = redirect("https://example.com/cb", ["aifocus_session=abc; HttpOnly"]);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("Location"), "https://example.com/cb");
  assert.equal(res.headers.get("Set-Cookie"), "aifocus_session=abc; HttpOnly");
  assertBaseline(res, "redirect()");
});

test("applySecurityHeaders: set-if-absent, and body/status survive the re-wrap", async () => {
  const original = new Response("payload", {
    status: 201,
    headers: { "Referrer-Policy": "no-referrer" },
  });
  const res = applySecurityHeaders(original);
  assert.equal(res.status, 201);
  assert.equal(await res.text(), "payload");
  // A handler that knows better keeps its own value.
  assert.equal(res.headers.get("Referrer-Policy"), "no-referrer");
  assertBaselineExcept(res, ["Referrer-Policy"]);
});

function assertBaselineExcept(res, except) {
  for (const name of BASELINE_NAMES) {
    if (except.includes(name)) continue;
    assert.equal(res.headers.get(name), SECURITY_HEADERS[name], `missing or wrong ${name}`);
  }
}

test("middleware: the decorated .md response and the root redirect are Function responses, so they carry the baseline set", async () => {
  // Direct .md request, decorated in code by decorateMarkdown.
  const mdRes = await onRequest({
    request: new Request("https://aifocus.blog/sandbox-summary.md"),
    next: async () =>
      new Response("# Summary", { status: 200, headers: { "Content-Type": "text/markdown" } }),
    env: {},
  });
  assert.equal(mdRes.headers.get("Content-Type"), "text/markdown; charset=utf-8");
  assertBaseline(mdRes, "decorated .md");

  // Root redirect, constructed in code when latest-post.txt resolves.
  const redirectRes = await onRequest({
    request: new Request("https://aifocus.blog/"),
    next: async () => new Response("<html>home</html>", { status: 200 }),
    env: {
      ASSETS: {
        fetch: async () => new Response("/model-half-life/", { status: 200 }),
      },
    },
  });
  assert.equal(redirectRes.status, 302);
  assert.equal(redirectRes.headers.get("Location"), "https://aifocus.blog/model-half-life/");
  assertBaseline(redirectRes, "root redirect");
});

test("middleware: passthrough (static) responses are left for the edge's _headers, not decorated twice", async () => {
  // The final next() wrap must NOT add the baseline set: static responses get
  // static/_headers applied at the edge, and setting the same headers in code
  // first would risk the edge joining its own values onto them. What the wrap
  // must do is preserve whatever upstream sent (plus Vary).
  const res = await onRequest({
    request: new Request("https://aifocus.blog/model-half-life/"),
    next: async () =>
      new Response("<html>Post</html>", {
        status: 200,
        headers: { "Content-Type": "text/html", "X-Content-Type-Options": "nosniff" },
      }),
    env: {},
  });
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff", "upstream headers preserved");
  assert.equal(res.headers.get("Vary"), "Accept");
  assert.equal(res.headers.get("Content-Security-Policy"), null, "no code-side CSP on static passthrough");
});

test("drift guard: the code-side baseline matches the /* block of static/_headers", () => {
  for (const [name, value] of Object.entries(headerBlock("/*"))) {
    assert.equal(
      SECURITY_HEADERS[name],
      value,
      `static/_headers sets ${name}: ${value} - functions/_lib/headers.js must carry the same value`,
    );
  }
  for (const name of BASELINE_NAMES) {
    assert.ok(headerBlock("/*")[name], `functions/_lib/headers.js sets ${name} but static/_headers /* does not`);
  }
});

// Headers of one rule block in static/_headers. A rule starts at an unindented
// (non-comment) line and runs until a blank line; everything inside it must be
// an indented `Name: value` header.
function headerBlock(rulePath) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const lines = fs.readFileSync(path.resolve(here, "../static/_headers"), "utf8").split("\n");
  const start = lines.findIndex((l) => l.trim() === rulePath);
  assert.notEqual(start, -1, `static/_headers has a ${rulePath} block`);
  const block = {};
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) break; // blank line ends the rule block
    if (/^\s*#/.test(line)) continue; // comment inside the block
    assert.ok(/^\s/.test(line), `line ${i + 1} of the ${rulePath} block must be an indented header line: ${line}`);
    const idx = line.indexOf(":");
    assert.ok(idx > 0, `line ${i + 1} of the ${rulePath} block is not a Name: value header: ${line}`);
    block[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return block;
}

// The directives the /admin/* block is allowed to narrow relative to /*. Every
// other directive must stay byte-identical to the /* value, because the guard's
// job there is accidental-drift detection. These directives are compared as
// source lists instead: adding a source is what the guard must catch, and
// narrowing one is the change (script-src, connect-src, and frame-src).
const NARROWABLE = ["script-src", "connect-src", "frame-src"];

// The CSP directive list as a comparable string, with each narrowable directive
// replaced by a placeholder so the two policies can be compared for every OTHER
// directive.
function directives(policy) {
  return policy
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => (NARROWABLE.includes(d.split(" ")[0]) ? `${d.split(" ")[0]} <narrowed>` : d))
    .join("; ");
}

// The sources of one directive in a policy, as a Set.
function directiveSources(policy, name) {
  const directive = policy
    .split(";")
    .map((d) => d.trim())
    .find((d) => d === name || d.startsWith(`${name} `));
  assert.ok(directive, `policy declares ${name}`);
  return new Set(directive.slice(name.length).trim().split(/\s+/).filter(Boolean));
}

test("drift guard: the /admin/* policy narrows script-src, connect-src, and frame-src and changes nothing else", () => {
  const policy = headerBlock("/admin/*")["Content-Security-Policy"];
  assert.ok(policy, "/admin/* declares its own Content-Security-Policy");
  const baseline = SECURITY_HEADERS["Content-Security-Policy"];

  // 'self' only: no 'unsafe-inline' (which would let an injected inline script
  // ride the moderator's Access cookie into /api/admin/*) and no third-party
  // host (which would let a compromised analytics/widget dependency do it).
  assert.deepEqual(
    directiveSources(policy, "script-src"),
    new Set(["'self'"]),
    "/admin/* script-src must be exactly 'self'",
  );

  // connect-src 'self' (aifocus-wn4o): assets/js/admin-page.js fetches only
  // /api/admin/*, so any other origin here is an exfil target for a first-party
  // module carrying moderator data. 'self' has to stay for those API calls, and
  // nothing else may appear - every origin this block lists is also allowed by
  // /*, so the only direction this directive can move is narrower.
  const connect = directiveSources(policy, "connect-src");
  assert.ok(connect.has("'self'"), "/admin/* connect-src must keep 'self' so the page can call /api/admin/*");
  assert.deepEqual(
    connect,
    new Set(["'self'"]),
    "/admin/* connect-src must be exactly 'self' - no origin the /* policy allows may reappear here",
  );

  // frame-src 'self': the moderation page embeds no third-party frames.
  assert.deepEqual(
    directiveSources(policy, "frame-src"),
    new Set(["'self'"]),
    "/admin/* frame-src must be exactly 'self'",
  );

  assert.equal(
    directives(policy),
    directives(baseline),
    "/admin/* CSP must be the /* CSP with only script-src, connect-src, and frame-src narrowed - change both together",
  );
});

// gh#170: gtag.js (loaded from script-src https://www.googletagmanager.com)
// sends GA4 collection beacons to more than one host. Production telemetry
// (/api/reports) recorded `csp-violation connect-src` for
// https://www.google.com/g/collect on published article pages because the
// policy allowed www.google-analytics.com and region1.google-analytics.com but
// not www.google.com, so the browser silently dropped the beacon. Pin every
// host the GA4 tag sends collection to: removing one fails the gate here
// instead of failing silently in the browser. The drift guard above keeps
// static/_headers and functions/_lib/headers.js carrying the same value.
// gh#172: the edge injects the Web Analytics beacon (a
// static.cloudflareinsights.com/beacon.min.js <script>) into every HTML page,
// /admin/* included. The /admin/* policy blocks it on purpose (script-src
// 'self', drift guard above), and functions/api/reports.js records each admin
// block with the outcome "edge" instead of "page". That classification relies
// on the baseline policy still allowing the beacon host: public pages never
// report the beacon, so an "edge" outcome would have nothing to mask. Removing
// the host from script-src fails the gate here instead of failing silently in
// every visitor's browser.
test("script-src keeps allowing the edge-injected Web Analytics beacon on public pages (gh#172)", () => {
  const script = directiveSources(SECURITY_HEADERS["Content-Security-Policy"], "script-src");
  assert.ok(
    script.has("https://static.cloudflareinsights.com"),
    "baseline script-src must allow https://static.cloudflareinsights.com - the edge-injected Web Analytics beacon on public pages",
  );
});

test("connect-src allows every host the GA4 tag sends collection beacons to (gh#170)", () => {
  const connect = directiveSources(SECURITY_HEADERS["Content-Security-Policy"], "connect-src");
  for (const host of [
    "https://www.googletagmanager.com",
    "https://www.google-analytics.com",
    "https://region1.google-analytics.com",
    "https://www.google.com",
  ]) {
    assert.ok(connect.has(host), `baseline connect-src must allow ${host} - GA4 collection beacon target`);
  }
});

// gh#171: /api/reports records a font-src report for a data: URL as extension
// (browser-injected) rather than page. That classification relies on two facts
// pinned here: font-src allows no data: source, and the built site declares no
// data: font. If a real first-party data: font is ever added, this test fails:
// revisit the classification in functions/api/reports.js then (and allow data:
// in font-src only if the font is genuinely the site's).
test("font-src allows no data: source, and the built site declares no data: font (gh#171)", (t) => {
  assert.deepEqual(
    directiveSources(SECURITY_HEADERS["Content-Security-Policy"], "font-src"),
    new Set(["'self'", "https://fonts.gstatic.com"]),
    "font-src must stay 'self' + fonts.gstatic.com: a data: source would make injected fonts indistinguishable from site fonts",
  );
  const here = path.dirname(fileURLToPath(import.meta.url));
  const publicDir = path.resolve(here, "../public");
  if (!fs.existsSync(path.join(publicDir, "index.html"))) {
    t.skip("site has not been built (run npm run build first)");
    return;
  }
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
      const full = path.join(dir, ent.name);
      return ent.isDirectory() ? walk(full) : [full];
    });
  // A data: font is a data: URL inside an @font-face src, or a font MIME type
  // anywhere in CSS. data: images in CSS are fine: img-src allows data:.
  const dataFontMime = /data:(?:font\/|application\/(?:x-font|font|woff|ttf|otf|vnd\.ms-fontobject))/i;
  const checkCss = (css, label) => {
    for (const block of css.match(/@font-face\s*{[^}]*}/gi) ?? []) {
      assert.ok(!/data:/i.test(block), `${label}: @font-face with a data: src is a first-party data: font; revisit the gh#171 classification in functions/api/reports.js`);
    }
    assert.ok(!dataFontMime.test(css), `${label}: a data: font MIME type is a first-party data: font; revisit the gh#171 classification in functions/api/reports.js`);
  };
  const files = walk(publicDir);
  const cssFiles = files.filter((f) => f.endsWith(".css"));
  assert.ok(cssFiles.length > 0, "the built site must publish CSS");
  for (const file of cssFiles) checkCss(fs.readFileSync(file, "utf8"), path.relative(publicDir, file));
  for (const file of files.filter((f) => f.endsWith(".html"))) {
    const html = fs.readFileSync(file, "utf8");
    for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      checkCss(m[1], `${path.relative(publicDir, file)} <style>`);
    }
  }
});

// #169: /api/reports records a browser report as an extension, not a page
// problem, when its source file or blocked URL starts with an add-on scheme
// (`<name>-extension:` or the bare `moz-extension` Firefox sends), when its
// source is Safari's `sandbox eval code`, or when a js-error stack names an
// `-extension://` URL. The rule also rests on two facts about the site, pinned
// here on the built output: no published path carries an extension scheme, and
// the site's own scripts define neither `giveSnapshot` nor `handlePageLoad`
// (the `Invalid URL` reports that docs/observability.md keeps in `look`). If a
// script of the site's ever has one of those names, this fails: revisit the
// classification in functions/api/reports.js and the Known noise entry then.
test("the built site serves no extension-scheme path and defines no giveSnapshot or handlePageLoad (#169)", (t) => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const publicDir = path.resolve(here, "../public");
  if (!fs.existsSync(path.join(publicDir, "index.html"))) {
    t.skip("site has not been built (run npm run build first)");
    return;
  }
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
      const full = path.join(dir, ent.name);
      return ent.isDirectory() ? walk(full) : [full];
    });
  const files = walk(publicDir);
  const scripts = files.filter((f) => f.endsWith(".js"));
  assert.ok(scripts.length > 0, "the built site must publish scripts");
  const checkScript = (code, label) => {
    assert.ok(
      !/\b(?:giveSnapshot|handlePageLoad)\b/.test(code),
      `${label}: a script of the site's defines giveSnapshot or handlePageLoad; the "Invalid URL" Known noise entry in docs/observability.md assumes one does not`,
    );
    assert.ok(
      !/-extension:\/\//.test(code),
      `${label}: a script of the site's names an -extension:// URL; revisit the add-on classification in functions/api/reports.js`,
    );
  };
  for (const file of scripts) checkScript(fs.readFileSync(file, "utf8"), path.relative(publicDir, file));
  for (const file of files.filter((f) => f.endsWith(".html"))) {
    const html = fs.readFileSync(file, "utf8");
    for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
      checkScript(m[1], `${path.relative(publicDir, file)} <script>`);
    }
  }
  for (const file of files) {
    const rel = path.relative(publicDir, file).split(path.sep).join("/");
    assert.ok(
      !/-extension:/i.test(rel),
      `${rel}: a published path contains "-extension:", which functions/api/reports.js could count as an add-on's script`,
    );
  }
});

// gh#86: fingerprinted JS/CSS is published under /assets/ (templates set a
// targetPath there before fingerprinting) because Pages _headers patterns
// allow a single splat and cannot match `name.<hash>.js` inside /js/, where
// static/js/ also publishes unhashed files at stable URLs (lab-embed.js,
// fabric-code.js, the browser-env worker, ...). An immutable rule scoped to
// /js/* would freeze those for a year. The rules below pin the split:
// immutable only where every file is content-hashed, a bounded policy for
// the unhashed /images/* tree (mirroring functions/_lib/og.js), and no
// immutable anywhere else.
function cacheControlRules() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const lines = fs.readFileSync(path.resolve(here, "../static/_headers"), "utf8").split("\n");
  const rules = {};
  let current = null;
  for (const line of lines) {
    if (/^\s*#/.test(line) || !line.trim()) continue;
    if (!/^\s/.test(line)) {
      current = line.trim();
      continue;
    }
    const m = line.trim().match(/^Cache-Control:\s*(.*)$/i);
    if (m && current) rules[current] = m[1];
  }
  return rules;
}

test("cache headers: fingerprinted /assets/* is immutable, /images/* is bounded, nothing else is immutable (gh#86)", () => {
  const rules = cacheControlRules();
  assert.equal(
    rules["/assets/*"],
    "public, max-age=31536000, immutable",
    "fingerprinted JS/CSS under /assets/* must be cached immutably",
  );
  assert.equal(
    rules["/images/*"],
    "public, max-age=86400, stale-while-revalidate=604800",
    "/images/* filenames are stable and unhashed, so the policy must stay bounded",
  );
  const immutable = Object.entries(rules)
    .filter(([, v]) => v.includes("immutable"))
    .map(([k]) => k);
  assert.deepEqual(
    immutable,
    ["/assets/*"],
    "immutable must stay scoped to /assets/* - /js/* also serves unhashed static files",
  );
});

test("cache headers: built output keeps every fingerprinted JS/CSS file under /assets/, none unhashed there (gh#86)", (t) => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const assetsDir = path.resolve(here, "../public/assets");
  if (!fs.existsSync(path.resolve(here, "../public/index.html"))) {
    t.skip("site has not been built (run npm run build first)");
    return;
  }
  assert.ok(fs.existsSync(assetsDir), "built site must publish fingerprinted JS/CSS under public/assets/");
  const hashed = /\.[0-9a-f]{16,}\.(?:js|css)$/i;
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
      const full = path.join(dir, ent.name);
      return ent.isDirectory() ? walk(full) : [full];
    });
  const assetFiles = walk(assetsDir);
  assert.ok(assetFiles.length > 0, "public/assets must not be empty");
  for (const file of assetFiles) {
    assert.match(
      path.basename(file),
      hashed,
      `${path.relative(path.resolve(here, ".."), file)} is under the immutable /assets/* rule but is not fingerprinted`,
    );
  }
  for (const legacy of ["../public/js", "../public/css"]) {
    const dir = path.resolve(here, legacy);
    if (!fs.existsSync(dir)) continue;
    for (const file of walk(dir)) {
      assert.doesNotMatch(
        path.basename(file),
        hashed,
        `${path.relative(path.resolve(here, ".."), file)} is fingerprinted but outside /assets/, so the immutable rule misses it`,
      );
    }
  }
});

test("every _headers line fits the 2,000 characters Pages reads; it silently ignores a longer one", () => {
  const lines = fs.readFileSync(new URL("../static/_headers", import.meta.url), "utf8").split("\n");
  const long = lines.flatMap((line, i) => (line.length > 2000 ? [`line ${i + 1}: ${line.length} characters`] : []));
  assert.deepEqual(long, []);
});

test("permission-replay-debugger route scopes Permissions-Policy to its embedded worker origin", () => {
  const block = headerBlock("/labs/delegated-authority/permission-replay-debugger/*");
  assert.equal(
    block["Permissions-Policy"],
    'camera=(self "https://permission-replay-debugger.kinlan-test.workers.dev"), microphone=(self "https://permission-replay-debugger.kinlan-test.workers.dev"), geolocation=(self "https://permission-replay-debugger.kinlan-test.workers.dev"), payment=(), usb=()',
  );
});

test("built /admin/ pages satisfy their own script-src 'self': no inline script, no on* handler, no third-party script", (t) => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pages = [
    "../public/admin/index.html",
    "../public/admin/accounts/index.html",
    "../public/admin/og/index.html",
    "../public/admin/bluesky/index.html",
    "../public/admin/fabric/index.html",
    "../public/admin/drafts/index.html",
  ];
  const existing = pages.map((rel) => path.resolve(here, rel)).filter((f) => fs.existsSync(f));
  if (existing.length === 0) {
    t.skip("public/admin/index.html does not exist (run npm run build first)");
    return;
  }
  assert.equal(existing.length, pages.length, "all 5 multi-page /admin/* tabs must be built");
  for (const file of existing) {
    const html = fs.readFileSync(file, "utf8");
    const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]);
    assert.ok(scripts.length > 0, `${file}: admin page must load its own bundled script`);
    for (const attrs of scripts) {
      const violation = adminScriptViolation(attrs);
      assert.ok(!violation, `${file}: ${violation}`);
    }
    assert.doesNotMatch(html, /\son[a-z]+=/i, `${file}: an on* handler is blocked by the /admin/* policy`);
    assert.doesNotMatch(html, /googletagmanager|speculationrules/i, `${file}: no analytics or speculation rules`);
  }
});

// The guard's own matching rules, unit-tested directly (aifocus-sy1d): the
// shapes below once PASSED the built-page check - a green gate on markup that
// script-src 'self' would break at runtime.
test("admin script guard: attr() is anchored so data-* cannot masquerade as src or type", () => {
  // \bsrc= matched inside data-src=, so a script carrying only data-src read
  // as external same-origin and skipped the inline-script rejection.
  assert.equal(attr(' data-src="/js/ok.js"', "src"), null);
  assert.equal(attr(' data-type="application/json"', "type"), null);
  // The anchor still reads genuine attributes, unquoted (hugo --minify) or
  // quoted, at string start or after whitespace.
  assert.equal(attr("src=/js/main.abc.js", "src"), "/js/main.abc.js");
  assert.equal(attr(' type="module" src="/admin/js/main.abc.js"', "src"), "/admin/js/main.abc.js");
  assert.equal(attr(' type="module"', "type"), "module");
});

test("admin script guard: src must start with exactly one '/' - no protocol-relative, no backslash form", () => {
  // '//evil.example/x.js' starts with '/', so startsWith("/") passed it; under
  // script-src 'self' the browser blocks it and /admin/ breaks silently.
  assert.match(
    adminScriptViolation(' src="//evil.example/x.js"'),
    /blocked by the \/admin\/\* policy/,
  );
  // The URL parser normalizes '\' to '/' in special schemes, so src=/\\host/x.js
  // resolves cross-origin exactly like the '//' form.
  assert.match(
    adminScriptViolation(' src="/\\\\evil.example/x.js"'),
    /blocked by the \/admin\/\* policy/,
  );
  assert.equal(adminScriptViolation(' src="/js/main.abc.js"'), null);
});

test("admin script guard: executable inline scripts are rejected, data blocks are skipped", () => {
  // data-src alone is NOT a src: the tag is executable inline and must be
  // rejected, not passed as external same-origin (aifocus-sy1d shape 2).
  assert.match(
    adminScriptViolation(' data-src="/js/ok.js"'),
    /^inline <script/,
  );
  // data-type alone is NOT a type: the tag is executable inline, so the
  // NON_EXECUTABLE skip must not fire on it.
  assert.match(
    adminScriptViolation(' data-type="application/json"'),
    /^inline <script/,
  );
  // Genuine data blocks stay skipped, and the bundled module script passes.
  assert.equal(adminScriptViolation(' type="application/ld+json"'), null);
  assert.equal(adminScriptViolation(' type="application/json"'), null);
  assert.equal(adminScriptViolation(' type="module" src="/admin/js/main.abc.js" integrity="abc" crossorigin="anonymous"'), null);
});

test("admin script guard: src is checked after character references decode and URL normalization (aifocus-yeda)", () => {
  // Each raw value here starts with a single '/', but the browser decodes
  // character references and then normalizes the URL (strips leading/trailing
  // C0 controls and spaces, removes every tab/LF/CR) BEFORE resolving it - so
  // each of these loads //evil.example, cross-origin. Reading raw markup, the
  // guard passed every one of them (aifocus-yeda).
  assert.match(adminScriptViolation(' src="/&#47;evil.example/x.js"'), /blocked by the \/admin\/\* policy/);
  assert.match(adminScriptViolation(' src="/&#x2f;evil.example/x.js"'), /blocked by the \/admin\/\* policy/);
  assert.match(adminScriptViolation(' src="/&sol;evil.example/x.js"'), /blocked by the \/admin\/\* policy/);
  assert.match(adminScriptViolation(' src="/&#9;&#47;evil.example/x.js"'), /blocked by the \/admin\/\* policy/);
  assert.match(adminScriptViolation(' src="/&NewLine;/evil.example/x.js"'), /blocked by the \/admin\/\* policy/);
  assert.match(adminScriptViolation(" src=/&#47;&#47;evil.example/x.js"), /blocked by the \/admin\/\* policy/);
  // Values that decode and normalize to a genuine path-absolute same-origin
  // URL still pass, including a decoded quote inside the path (the browser
  // percent-encodes it; still same-origin).
  assert.equal(adminScriptViolation(' src="/js/main.abc.js"'), null);
  assert.equal(adminScriptViolation(' src="/a&quot;b/c.js"'), null);
  // attr() exposes the DECODED value, which is what the checks above rely on.
  assert.equal(attr(' src="/&#47;evil"', "src"), "//evil");
});
