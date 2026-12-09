import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { fetchSpecForCdp, sanitizeInterceptedResponseHeaders } from "./cdp-harness.js";
import { discoverAndMaterializeApi, materializeLazySpec, processHtmlDocument } from "./pipeline.js";
import { validateTargetOrigin } from "./surface-synthesizer.js";
import { TransportRouter } from "./transports/index.js";

const MATRIX_APPS = [
  {
    slug: "pulse-cadence",
    expectedSpecs: 3,
    windowApiCalls: [
      { path: "heartRate.watch", segments: ["heartRate", "watch"], argShapes: [{ kind: "function" }, { kind: "object" }] },
      { path: "haptics.pulse", segments: ["haptics", "pulse"], argShapes: [{ kind: "string" }] },
      { path: "thermal.read", segments: ["thermal", "read"], argShapes: [] },
    ],
  },
  {
    slug: "quiet-breath",
    expectedSpecs: 2,
    windowApiCalls: [
      { path: "haptics.pulse", segments: ["haptics", "pulse"], argShapes: [{ kind: "string" }] },
      { path: "heartRate.watch", segments: ["heartRate", "watch"], argShapes: [{ kind: "function" }, { kind: "object" }] },
    ],
  },
  {
    slug: "lumen-folio",
    expectedSpecs: 1,
    windowApiCalls: [
      { path: "ambientLight.read", segments: ["ambientLight", "read"], argShapes: [] },
      { path: "ambientLight.watch", segments: ["ambientLight", "watch"], argShapes: [{ kind: "function" }, { kind: "object" }] },
    ],
  },
  {
    slug: "frame-governor",
    expectedSpecs: 1,
    windowApiCalls: [
      { path: "computePressure.watch", segments: ["computePressure", "watch"], argShapes: [{ kind: "function" }, { kind: "object" }] },
    ],
  },
  {
    slug: "studio-deck",
    expectedSpecs: 6,
    windowApiCalls: [
      { path: "accelerator.getHardwareSummary", segments: ["accelerator", "getHardwareSummary"], argShapes: [] },
      { path: "thermal.read", segments: ["thermal", "read"], argShapes: [] },
      { path: "presence.getSnapshot", segments: ["presence", "getSnapshot"], argShapes: [] },
      { path: "localVision.analyzeText", segments: ["localVision", "analyzeText"], argShapes: [{ kind: "object" }] },
      { path: "desktopShell.getEnvironment", segments: ["desktopShell", "getEnvironment"], argShapes: [] },
      { path: "fileWorkspace.listFiles", segments: ["fileWorkspace", "listFiles"], argShapes: [] },
    ],
  },
];

const METHODS = ["webidl.html", "prose.html", "sri-link.html", "lazy-spec.html", "window-api.html"];

function toCdpHeaderArray(headers) {
  const arr = [];
  for (const [name, value] of headers.entries()) {
    arr.push({ name, value });
  }
  return arr;
}

export async function runPublicOriginE2e({
  targetUrl,
  mock = true,
  onLog = console.log,
} = {}) {
  const validated = validateTargetOrigin(targetUrl);
  const baseUrl = `${validated.origin}/`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-runtime-public-e2e-"));
  const router = new TransportRouter({ autoConsent: true });

  const stats = {
    origin: validated.origin,
    portalChecked: false,
    canonicalAppsChecked: 0,
    matrixPagesChecked: 0,
    eagerSpecsVerified: 0,
    lazySpecsVerified: 0,
    windowApiEndpointsVerified: 0,
  };

  const fetchSpec = (specUrl) =>
    fetchSpecForCdp(specUrl, {
      workbenchOrigin: "http://127.0.0.1:49999",
      pageOrigin: validated.origin,
      allowedOrigins: [validated.origin],
      allowRemoteSpecs: false,
    });

  try {
    onLog(`[public-e2e] Checking root portal ${baseUrl}...`);
    const portalRes = await fetch(baseUrl, { redirect: "follow", signal: AbortSignal.timeout(15_000) });
    assert.equal(portalRes.status, 200, `Portal ${baseUrl} expected 200, got ${portalRes.status}`);
    const portalHtml = await portalRes.text();

    // Confirm sanitizeInterceptedResponseHeaders strips CDN content-encoding/etag/content-length
    const rawCdpHeaders = toCdpHeaderArray(portalRes.headers);
    const sanitizedHeaders = sanitizeInterceptedResponseHeaders(rawCdpHeaders, portalHtml);
    for (const strippedName of ["content-encoding", "content-length", "transfer-encoding", "etag"]) {
      assert.equal(
        sanitizedHeaders.some((h) => h.name.toLowerCase() === strippedName),
        false,
        `sanitizeInterceptedResponseHeaders must strip '${strippedName}'`,
      );
    }
    assert.ok(
      sanitizedHeaders.some((h) => h.name.toLowerCase() === "content-type"),
      "sanitizeInterceptedResponseHeaders must preserve content-type",
    );

    for (const app of MATRIX_APPS) {
      for (const method of METHODS) {
        assert.ok(
          portalHtml.includes(`./${app.slug}/${method}`),
          `Portal missing matrix link ./${app.slug}/${method}`,
        );
      }
    }
    stats.portalChecked = true;
    onLog("[public-e2e] Root portal + response header sanitization verified.");

    const llmOptions = mock ? { mock: true } : {};

    for (const app of MATRIX_APPS) {
      const canonUrl = new URL(`./${app.slug}/`, baseUrl).toString();
      const canonRes = await fetch(canonUrl, { redirect: "follow", signal: AbortSignal.timeout(15_000) });
      assert.equal(canonRes.status, 200, `Canonical ${canonUrl} expected 200, got ${canonRes.status}`);

      // Verify ./style.css and ./app.js resolve cleanly relative to the live URL
      for (const assetName of ["style.css", "app.js"]) {
        const assetUrl = new URL(`./${assetName}`, canonRes.url).toString();
        const assetRes = await fetch(assetUrl, { redirect: "follow", signal: AbortSignal.timeout(15_000) });
        assert.equal(assetRes.status, 200, `Asset ${assetUrl} expected 200, got ${assetRes.status}`);
      }
      stats.canonicalAppsChecked += 1;

      for (const method of METHODS) {
        const pageUrl = new URL(`./${app.slug}/${method}`, baseUrl).toString();
        const pageRes = await fetch(pageUrl, { redirect: "follow", signal: AbortSignal.timeout(15_000) });
        assert.equal(pageRes.status, 200, `Page ${pageUrl} expected 200, got ${pageRes.status}`);
        const html = await pageRes.text();
        const effectiveUrl = pageRes.url || pageUrl;
        stats.matrixPagesChecked += 1;

        if (method === "webidl.html" || method === "prose.html" || method === "sri-link.html") {
          const out = await processHtmlDocument({
            html,
            url: effectiveUrl,
            fetchSpec,
            router,
            llmOptions,
            useCache: false,
            cacheDir: tmpDir,
          });
          assert.equal(
            out.artifacts.length,
            app.expectedSpecs,
            `${effectiveUrl} expected ${app.expectedSpecs} specs, got ${out.artifacts.length}`,
          );
          for (const art of out.artifacts) {
            assert.equal(art.verification?.ok, true, `${effectiveUrl} spec ${art.mount} verification failed`);
            stats.eagerSpecsVerified += 1;
          }
        } else if (method === "lazy-spec.html") {
          const lazyOut = await processHtmlDocument({
            html,
            url: effectiveUrl,
            fetchSpec,
            router,
            llmOptions,
            useCache: false,
            cacheDir: tmpDir,
          });
          assert.equal(
            lazyOut.specs.length,
            app.expectedSpecs,
            `${effectiveUrl} expected ${app.expectedSpecs} lazy specs, got ${lazyOut.specs.length}`,
          );
          for (const spec of lazyOut.specs) {
            assert.equal(spec.mode, "lazy-proxy", `${effectiveUrl} expected lazy-proxy mode`);
            const mat = await materializeLazySpec({
              specMeta: {
                href: spec.href,
                mount: spec.mount,
                transport: spec.transport,
                format: spec.format,
              },
              trigger: { prop: "call" },
              fetchSpec,
              router,
              llmOptions,
              useCache: false,
              cacheDir: tmpDir,
            });
            assert.equal(mat.provenance.mount, spec.mount);
            assert.equal(mat.provenance.verification?.ok, true, `${effectiveUrl} lazy ${spec.mount} failed verify`);
            stats.lazySpecsVerified += 1;
          }
        } else if (method === "window-api.html") {
          assert.equal(
            /<script[^>]*type=["']text\/spec["']|<link[^>]*rel=["'](?:capability-spec|spec)["']/i.test(html),
            false,
            `${effectiveUrl} must declare zero capability spec tags`,
          );
          const scriptMatches = [...html.matchAll(/<script[^>]*type=["']module["'][^>]*>([\s\S]*?)<\/script>/gi)];
          const inlineScript = scriptMatches.map((m) => m[1]).join("\n");
          for (const callSpec of app.windowApiCalls) {
            const disc = await discoverAndMaterializeApi({
              request: {
                path: callSpec.path,
                segments: callSpec.segments,
                argShapes: callSpec.argShapes,
                callerContext: inlineScript,
                hadUserActivation: true,
              },
              router,
              llmOptions,
              useCache: false,
              cacheDir: tmpDir,
            });
            assert.equal(disc.status, "materialized", `${effectiveUrl} window.api.${callSpec.path} status`);
            assert.equal(
              disc.provenance?.verification?.ok,
              true,
              `${effectiveUrl} window.api.${callSpec.path} verification failed`,
            );
            stats.windowApiEndpointsVerified += 1;
          }
        }
      }
      onLog(`[public-e2e] Verified ${app.slug} across all 5 methods.`);
    }

    onLog(
      `[public-e2e] PASS on ${stats.origin}: portal=ok, canonical=${stats.canonicalAppsChecked}/5, matrixPages=${stats.matrixPagesChecked}/25, eagerSpecs=${stats.eagerSpecsVerified}/39, lazySpecs=${stats.lazySpecsVerified}/13, windowApi=${stats.windowApiEndpointsVerified}/14`,
    );
    return stats;
  } finally {
    router.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  let targetUrl = process.env.PUBLIC_STANDALONE_URL || "";
  let mock = true;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg.startsWith("--url=")) {
      targetUrl = arg.slice("--url=".length);
    } else if (arg === "--url" && argv[i + 1]) {
      targetUrl = String(argv[++i]);
    } else if (arg === "--live") {
      mock = false;
    } else if (arg === "--mock") {
      mock = true;
    }
  }
  return { targetUrl, mock };
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const { targetUrl, mock } = parseCliArgs(process.argv.slice(2));
  if (!targetUrl) {
    console.error("Usage: node src/verify-public-e2e.js --url=https://<worker-url> [--live]");
    process.exit(2);
  }
  runPublicOriginE2e({ targetUrl, mock }).catch((err) => {
    console.error(`[public-e2e] FAIL: ${err?.stack || err?.message || err}`);
    process.exit(1);
  });
}
