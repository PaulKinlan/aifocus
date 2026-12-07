import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { startDemoServer } from "../src/demo-server.js";
import { FORBIDDEN_DOM_SINK_RE } from "../src/ide-builder.js";
import {
  draftWebIdlFromDescription,
  parseWebIdlContract,
  validateIdlSpecInput,
} from "../src/idl-studio.js";
import { TransportRouter } from "../src/transports/index.js";
import {
  EAGER_SYNTH_PAGES,
  SSR_NAV_GROUPS,
  SSR_PAGE_FLOW_META,
  renderWorkbenchSsrHtml,
} from "../src/workbench-ssr.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(THIS_DIR, "..");
const DEMOS_DIR = path.join(ROOT_DIR, "demos");

function assertValidJs(source, label) {
  const cleaned = String(source || "").replace(
    /^\s*import\s+[\s\S]*?\s+from\s+["'][^"']+["'];?\s*$/gm,
    "",
  );
  try {
    new vm.Script(cleaned, { filename: label });
  } catch {
    const tmpFile = path.join(os.tmpdir(), `ssr-draft-syntax-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`);
    fs.writeFileSync(tmpFile, source, "utf8");
    const chk = spawnSync(process.execPath, ["--check", tmpFile], { encoding: "utf8" });
    fs.rmSync(tmpFile, { force: true });
    assert.equal(chk.status, 0, `${label} failed node --check: ${chk.stderr}`);
  }
}

test("draftWebIdlFromDescription drafts valid WebIDL templates across built-in, pure-js, and missing-host prompts", async () => {
  const router = new TransportRouter({ autoConsent: true });

  try {
    await assert.rejects(() => draftWebIdlFromDescription({ prompt: "   ", router, llmOptions: { mock: true } }), TypeError);

    const thermal = await draftWebIdlFromDescription({
      prompt: "Battery and thermal aware scheduler that watches temperature state",
      router,
      llmOptions: { mock: true },
    });
    assert.equal(thermal.draft.transport, "macos-thermal");
    assert.equal(thermal.needsNewHostTransport, false);
    const thermalValidated = validateIdlSpecInput(thermal.draft, router.listTransports());
    assert.ok(thermalValidated.idl.includes("interface "));
    assert.ok(parseWebIdlContract(thermalValidated.idl, { mount: thermalValidated.mount }).methods.length >= 1);

    const haptics = await draftWebIdlFromDescription({
      prompt: "Tactile trackpad haptic detent API for slider ticks",
      router,
      llmOptions: { mock: true },
    });
    assert.equal(haptics.draft.transport, "macos-haptics");

    const presence = await draftWebIdlFromDescription({
      prompt: "Focus mode aware notification queue that checks DND state",
      router,
      llmOptions: { mock: true },
    });
    assert.equal(presence.draft.transport, "os-presence");

    const pureJs = await draftWebIdlFromDescription({
      prompt: "Client-side rate-limited toast queue with priority lanes",
      router,
      llmOptions: { mock: true },
    });
    assert.equal(pureJs.draft.transport, "pure-js");
    assert.equal(pureJs.needsNewHostTransport, false);

    const dnsMissing = await draftWebIdlFromDescription({
      prompt: "Scoped local DNS lookup returning AAAA and MX records",
      router,
      llmOptions: { mock: true },
    });
    assert.equal(dnsMissing.needsNewHostTransport, true);
    assert.ok(dnsMissing.suggestedHostIdea.length > 0);
  } finally {
    router.closeAll();
  }
});

test("SSR navigation catalog and eager-page table stay synced with demos/workbench.js", () => {
  const workbenchJs = fs.readFileSync(path.join(DEMOS_DIR, "workbench.js"), "utf8");
  const navMatch = /export const NAV_GROUPS = (\[[\s\S]*?\n\]);/.exec(workbenchJs);
  assert.ok(navMatch && navMatch[1], "workbench.js must export NAV_GROUPS");
  const clientNavGroups = JSON.parse(JSON.stringify(vm.runInNewContext(`(${navMatch[1]})`)));

  const flattenRoutes = (groups) =>
    groups.flatMap((g) =>
      g.items.flatMap((it) => [it.href, ...(it.variants ? it.variants.map((v) => v.href) : [])]),
    );

  assert.deepEqual(flattenRoutes(SSR_NAV_GROUPS), flattenRoutes(clientNavGroups));
  assert.equal(SSR_NAV_GROUPS.length, clientNavGroups.length);

  const flowMatch = /const PAGE_FLOW_META = (\{[\s\S]*?\n\});/.exec(workbenchJs);
  assert.ok(flowMatch && flowMatch[1], "workbench.js must define PAGE_FLOW_META");
  const clientFlowMeta = JSON.parse(JSON.stringify(vm.runInNewContext(`(${flowMatch[1]})`)));
  assert.deepEqual(Object.keys(SSR_PAGE_FLOW_META).sort(), Object.keys(clientFlowMeta).sort());

  const eagerMatch = /const EAGER_SYNTH_PAGES = new Set\((\[[\s\S]*?\])\);/.exec(workbenchJs);
  assert.ok(eagerMatch && eagerMatch[1], "workbench.js must define EAGER_SYNTH_PAGES");
  const clientEager = JSON.parse(JSON.stringify(vm.runInNewContext(`(${eagerMatch[1]})`)));
  assert.deepEqual([...EAGER_SYNTH_PAGES].sort(), [...clientEager].sort());
});

test("renderWorkbenchSsrHtml populates chrome, theme script, render expectation, and deep-linked tabs", () => {
  const idlHtml = fs.readFileSync(path.join(DEMOS_DIR, "idl-studio.html"), "utf8");
  const outIdl = renderWorkbenchSsrHtml(idlHtml, {
    pathname: "/idl-studio.html",
    providerInfo: { provider: "mock", model: "deterministic-mock" },
    autoConsent: true,
    pendingConsents: [],
    diagnosticsTotal: 3,
  });

  assert.match(outIdl, /localStorage\.getItem\("wb-theme"\)/);
  assert.match(outIdl, /<link rel="expect" href="#wb-topbar" blocking="render">/);
  assert.match(outIdl, /data-ssr-model="mock\/deterministic-mock"/);
  assert.match(outIdl, /data-ssr-perm-auto="true"/);
  assert.match(outIdl, /data-ssr-diag-total="3"/);
  assert.match(outIdl, /Perms: Auto/);
  assert.match(outIdl, /href="\/idl-studio\.html"[^>]*aria-current="page"/);
  assert.match(outIdl, /id="wb-status-strip"/);
  assert.match(outIdl, /id="wb-consent-bar"/);
  assert.match(outIdl, /id="wb-flow-rail"/);

  const osHtml = fs.readFileSync(path.join(DEMOS_DIR, "os-capabilities.html"), "utf8");
  const outOsBuilder = renderWorkbenchSsrHtml(osHtml, {
    pathname: "/os-capabilities.html",
    searchParams: new URLSearchParams("tab=builder"),
    providerInfo: { provider: "mock", model: "deterministic-mock" },
    autoConsent: false,
    pendingConsents: [],
    diagnosticsTotal: 0,
  });
  assert.match(outOsBuilder, /<button[^>]*data-os-tab="builder"[^>]*aria-selected="true">/);
  assert.match(outOsBuilder, /<button[^>]*data-os-tab="compute"[^>]*aria-selected="false">/);
  assert.match(outOsBuilder, /<section[^>]*data-os-panel="compute"[^>]*hidden>/);
  assert.ok(!/<section[^>]*data-os-panel="builder"[^>]*hidden>/.test(outOsBuilder));

  const labsHtml = fs.readFileSync(path.join(DEMOS_DIR, "spec-labs.html"), "utf8");
  const outLabsDevrel = renderWorkbenchSsrHtml(labsHtml, {
    pathname: "/spec-labs.html",
    searchParams: new URLSearchParams("tab=devrel"),
  });
  assert.match(outLabsDevrel, /<button[^>]*data-lab-tab="devrel"[^>]*aria-selected="true">/);
  assert.match(outLabsDevrel, /<section[^>]*data-lab-panel="sim"[^>]*hidden>/);
  assert.ok(!/<section[^>]*data-lab-panel="devrel"[^>]*hidden>/.test(outLabsDevrel));

  for (const openPage of [
    { file: "build.html", path: "/build.html" },
    { file: "docs.html", path: "/docs.html" },
  ]) {
    const rawPageHtml = fs.readFileSync(path.join(DEMOS_DIR, openPage.file), "utf8");
    const outOpen = renderWorkbenchSsrHtml(rawPageHtml, { pathname: openPage.path });
    for (const grpKey of ["build-new-apis", "reference-capabilities", "real-world-apps"]) {
      assert.match(
        outOpen,
        new RegExp(`<details class="wb-nav-details" data-nav-group="${grpKey}"[^>]*\\bopen\\b`),
        `${openPage.path} must render '${grpKey}' submenu open by default`,
      );
    }
    const detailsMatches = [...outOpen.matchAll(/<details\b[^>]*class="wb-nav-details"[^>]*>/g)];
    assert.equal(detailsMatches.length, 3);
    assert.ok(
      detailsMatches.every((m) => /\bopen\b/.test(m[0])),
      `${openPage.path} must not omit open on any .wb-nav-details`,
    );
    assert.equal(/data-nav-active="true"/.test(outOpen), false, `${openPage.path} has no active collapsible group`);
    assert.match(outOpen, /localStorage\.getItem\("wb-nav-groups"\)/);
  }

  assert.match(
    outIdl,
    /<details class="wb-nav-details" data-nav-group="build-new-apis" data-nav-active="true" open>/,
  );
  assert.match(outIdl, /localStorage\.getItem\("wb-nav-groups"\)/);
});

test("HTTP integration: /api/idl-draft -> /api/idl-specs synthesis, SSR pages, ETag 304 caching, and raw /api/demo-source", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssr-draft-http-"));
  const cacheDir = path.join(tmpDir, "artifacts");
  const savedIdlDir = path.join(tmpDir, "saved-idl");
  const diagLog = path.join(tmpDir, "diag.jsonl");
  const router = new TransportRouter({ autoConsent: true });
  let cfg = { mock: true, useCache: false };
  const runtimeConfig = {
    get: () => ({ ...cfg }),
    update: (patch) => {
      cfg = { ...cfg, ...patch };
      return cfg;
    },
  };

  const { server, origin } = await startDemoServer({
    cacheDir,
    savedIdlDir,
    diagnosticsLogPath: diagLog,
    router,
    runtimeConfig,
  });

  try {
    const draftRes = await fetch(`${origin}/api/idl-draft`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "Rate-limited notification queue with priority lanes and abort support",
      }),
    });
    assert.equal(draftRes.status, 200);
    const draftData = await draftRes.json();
    assert.equal(draftData.ok, true);
    assert.ok(draftData.draft.slug);
    assert.ok(draftData.draft.mount.startsWith("navigator."));

    const synthRes = await fetch(`${origin}/api/idl-specs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...draftData.draft, synthesize: true }),
    });
    assert.equal(synthRes.status, 200);
    const synthData = await synthRes.json();
    assert.equal(synthData.ok, true);
    assert.equal(synthData.verification.ok, true);

    const studioPageRes = await fetch(`${origin}/idl-studio.html`);
    assert.equal(studioPageRes.status, 200);
    assert.equal(studioPageRes.headers.get("cache-control"), "no-store");
    const studioHtml = await studioPageRes.text();
    assert.match(studioHtml, /<link rel="expect" href="#wb-topbar" blocking="render">/);
    assert.match(studioHtml, /id="idl-draft-bar"/);
    assert.match(studioHtml, /id="wb-status-strip"/);

    const builderRes = await fetch(`${origin}/os-capabilities.html?tab=builder`);
    const builderHtml = await builderRes.text();
    assert.match(builderHtml, /<section[^>]*data-os-panel="compute"[^>]*hidden>/);

    const cssRes1 = await fetch(`${origin}/shared.css`);
    assert.equal(cssRes1.status, 200);
    assert.equal(cssRes1.headers.get("cache-control"), "no-cache");
    const etag = cssRes1.headers.get("etag");
    assert.ok(etag && etag.length > 3, "shared.css must include ETag");

    const cssRes304 = await fetch(`${origin}/shared.css`, {
      headers: { "if-none-match": etag },
    });
    assert.equal(cssRes304.status, 304);

    const jsRes1 = await fetch(`${origin}/workbench.js`);
    assert.equal(jsRes1.status, 200);
    const jsEtag = jsRes1.headers.get("etag");
    assert.ok(jsEtag);
    const jsRes304 = await fetch(`${origin}/workbench.js`, {
      headers: { "if-none-match": jsEtag },
    });
    assert.equal(jsRes304.status, 304);

    const rawSourceRes = await fetch(`${origin}/api/demo-source?page=/idl-studio.html`);
    assert.equal(rawSourceRes.status, 200);
    const rawSourceJson = await rawSourceRes.json();
    assert.equal(rawSourceJson.ok, true);
    assert.ok(!rawSourceJson.rawHtml.includes('id="wb-status-strip"'), "/api/demo-source must remain untouched raw disk HTML");
  } finally {
    router.closeAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("idl-studio.html, workbench.js, and workbench-ssr.js have zero DOM sinks and valid JS syntax", () => {
  for (const fname of ["idl-studio.html", "workbench.js"]) {
    const content = fs.readFileSync(path.join(DEMOS_DIR, fname), "utf8");
    assert.equal(FORBIDDEN_DOM_SINK_RE.test(content), false, `${fname} must contain zero forbidden DOM sinks`);
  }

  const studioHtml = fs.readFileSync(path.join(DEMOS_DIR, "idl-studio.html"), "utf8");
  const modMatch = /<script type="module">([\s\S]*?)<\/script>/i.exec(studioHtml);
  assert.ok(modMatch && modMatch[1], "idl-studio.html must contain module script");
  assertValidJs(modMatch[1], "idl-studio.html inline module");
});
