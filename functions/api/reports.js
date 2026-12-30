// POST /api/reports: problems that browsers met on the site's pages.
//
// Browsers send Content-Security-Policy violations, crashes, deprecations and
// interventions here by themselves, because static/_headers names this address
// in Reporting-Endpoints and in the policy's report-to and report-uri.
// assets/js/page-reports.js sends uncaught script errors and WebMCP tool calls
// in the same format.
//
// Anyone can post here, so a report is a hint and not evidence: rows go to
// Analytics Engine only, every field is cut short, and the number accepted is
// limited.

import { applySecurityHeaders } from "../_lib/headers.js";
import { readBoundedBytes } from "../_lib/read-bounded.js";
import { clientOf, record, redact, routeOf } from "../_lib/telemetry.js";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_REPORTS = 20;
const MAX_PER_MINUTE = 300;

const respond = (status, headers) => applySecurityHeaders(new Response(null, { status, headers }));

// Counted in memory for each running copy of the site: enough to blunt a flood
// without a database write for every report.
let minute = 0;
let accepted = 0;
function underLimit(now = Date.now()) {
  const current = Math.floor(now / 60_000);
  if (current !== minute) {
    minute = current;
    accepted = 0;
  }
  accepted += 1;
  return accepted <= MAX_PER_MINUTE;
}

// A URL without its query; for a page's own origin, only the path. CSP also
// reports keywords such as "inline" and "eval" here, which pass through.
function place(value, host) {
  const text = String(value ?? "");
  try {
    const url = new URL(text);
    if (!/^https?:$/.test(url.protocol)) return url.protocol;
    return url.host === host ? routeOf(url.pathname) : `${url.origin}${routeOf(url.pathname)}`;
  } catch {
    return redact(text, 120);
  }
}

const at = (body, host) =>
  body.sourceFile ? ` at ${place(body.sourceFile, host)}:${Number(body.lineNumber) || 0}` : "";

// The Cloudflare Web Analytics beacon that Cloudflare Pages injects at the
// edge into every HTML page: https://static.cloudflareinsights.com/beacon.min.js,
// optionally followed by a version suffix (/beacon.min.js/vce<40 hex>).
const BEACON = /^\/beacon\.min\.js(?:\/|$)/;
function edgeBeacon(blockedURL) {
  try {
    const url = new URL(blockedURL);
    return url.protocol === "https:" && url.host === "static.cloudflareinsights.com" && BEACON.test(url.pathname);
  } catch {
    return false;
  }
}

// Scripts that a browser add-on or a user script put in the page. Reports name
// them by scheme ("moz-extension" from Firefox has nothing after it), and Safari
// runs user scripts as "sandbox eval code". Each field is tested on its own, so an
// ordinary URL that ends in "-extension" is not one of these.
const ADD_ON = /^[a-z-]+-extension(?::|$)/;
const fromAddOn = ({ sourceFile, blockedURL, stack }) =>
  ADD_ON.test(sourceFile) || ADD_ON.test(blockedURL) || sourceFile === "sandbox eval code" || /-extension:\/\//.test(stack);

const SHAPES = {
  "csp-violation": (b, host) => ({
    name: b.effectiveDirective,
    detail: `${place(b.blockedURL, host)}${at(b, host)}`,
  }),
  crash: (b) => ({ name: b.reason || "unknown", detail: redact(b.stack ?? "") }),
  deprecation: (b, host) => ({ name: b.id, detail: `${redact(b.message, 300)}${at(b, host)}` }),
  intervention: (b, host) => ({ name: b.id, detail: `${redact(b.message, 300)}${at(b, host)}` }),
  "permissions-policy-violation": (b, host) => ({
    name: b.policyId ?? b.featureId,
    detail: `${redact(b.message, 300)}${at(b, host)}`,
  }),
  "js-error": (b, host) => ({
    name: redact(b.message, 120),
    detail: `${redact(b.stack, 400)}${at(b, host)}`,
  }),
  "webmcp-call": (b) => ({ name: b.tool, result: b.outcome, ms: b.ms }),
};

// Safari and older Firefox versions send one violation in the report-uri shape.
function fromReportUri(old) {
  return {
    type: "csp-violation",
    url: old["document-uri"],
    body: {
      effectiveDirective: old["effective-directive"] || String(old["violated-directive"] ?? "").split(" ")[0],
      blockedURL: old["blocked-uri"],
      sourceFile: old["source-file"],
      lineNumber: old["line-number"],
    },
  };
}

export async function onRequestPost({ request, env }) {
  const bytes = await readBoundedBytes(request, MAX_BODY_BYTES);
  if (!bytes) return respond(413);
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return respond(400);
  }
  const { host } = new URL(request.url);
  const list = Array.isArray(payload) ? payload : [payload?.["csp-report"] ? fromReportUri(payload["csp-report"]) : payload];

  for (const report of list.slice(0, MAX_REPORTS)) {
    const shape = Object.hasOwn(SHAPES, report?.type ?? "") ? SHAPES[report.type] : null;
    const body = report?.body;
    if (!shape || !body || typeof body !== "object") continue;
    let page;
    try {
      page = new URL(report.url);
    } catch {
      continue;
    }
    if (page.host !== host) continue;
    if (!underLimit()) return respond(429, { "Retry-After": "60" });
    const { name, detail, result, ms } = shape(body, host);
    // A font-src report for a data: URL is one of these: the site's stylesheets
    // declare no data: font (pinned on the built output in
    // tests/security-headers.test.mjs), so the font was injected by the visitor's
    // browser - an extension, a reader app or a user script. Browsers cut data:
    // URLs to the scheme in reports ("data:" via the Reporting API, "data" via
    // report-uri), so fromAddOn cannot recognise it (gh#171).
    const injectedFont =
      report.type === "csp-violation" &&
      /^font-src(?:-elem)?$/.test(String(body.effectiveDirective ?? "")) &&
      /^data(?::|$)/.test(String(body.blockedURL ?? ""));
    const extension = injectedFont || fromAddOn(body);
    // Cloudflare Pages injects the Web Analytics beacon at the edge into every
    // HTML page, /admin/* included, and the admin policy blocks third-party
    // scripts on purpose (static/_headers). Every admin view therefore reports
    // one blocked beacon: the hosting platform's doing and the intended
    // outcome, not a page problem, so it is recorded with the outcome "edge"
    // and stays out of the daily problem list. Outside /admin/* the /* policy
    // allows the beacon host, so a block there still counts as a page problem
    // (tests/security-headers.test.mjs pins that premise).
    const edge = report.type === "csp-violation" && /^script-src(?:-elem)?$/.test(body.effectiveDirective)
      && /^\/admin(?:\/|$)/.test(page.pathname) && edgeBeacon(body.blockedURL);
    record(env, "browser", {
      host,
      route: routeOf(page.pathname),
      method: report.type.slice(0, 10),
      client: clientOf(request.headers.get("User-Agent")),
      name: `${report.type} ${redact(name, 80)}`,
      outcome: result ? redact(result, 20) : extension ? "extension" : edge ? "edge" : "page",
      detail,
      ms,
    });
  }
  return respond(204);
}

export const onRequest = () => respond(405, { Allow: "POST" });
