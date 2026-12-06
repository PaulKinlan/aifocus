import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DEFAULT_IDE_DEMOS_DIR,
  FORBIDDEN_DOM_SINK_RE,
  IDE_DEMO_API_STYLES,
  IDE_DEMO_MAX_FIELD_BYTES,
  IDE_DEMO_STARTERS,
  deleteIdeDemo,
  exportStandaloneIdeHtml,
  generateIdeDemo,
  getIdeDemo,
  listIdeDemos,
  saveIdeDemo,
  validateIdeDemoInput,
} from "../src/ide-builder.js";
import { TransportRouter } from "../src/transports/index.js";

function makeTempDir(prefix = "ide-builder-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDirSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

function assertValidModuleJs(jsSource, label) {
  const res = spawnSync(process.execPath, ["--check", "--input-type=module"], {
    input: jsSource,
    encoding: "utf8",
  });
  assert.equal(
    res.status,
    0,
    `${label} failed node --check --input-type=module:\n${res.stderr || res.stdout}`,
  );
}

test("IDE_DEMO_STARTERS exposes 5 deeply frozen, zero-innerHTML, syntax-valid mini-apps", () => {
  assert.ok(DEFAULT_IDE_DEMOS_DIR.endsWith(path.join(".cache", "ide-demos")));
  assert.deepEqual(IDE_DEMO_API_STYLES, ["proxy", "spec"]);
  assert.equal(IDE_DEMO_MAX_FIELD_BYTES, 64 * 1024);

  assert.equal(IDE_DEMO_STARTERS.length, 5);
  assert.ok(Object.isFrozen(IDE_DEMO_STARTERS));
  assert.deepEqual(
    IDE_DEMO_STARTERS.map((s) => s.id),
    [
      "dns-inspector",
      "haptic-bpm-pad",
      "ambient-focus-timer",
      "desktop-build-hud",
      "local-ai-scratchpad",
    ],
  );

  for (const starter of IDE_DEMO_STARTERS) {
    assert.ok(Object.isFrozen(starter), `starter ${starter.id} should be frozen`);
    assert.ok(Object.isFrozen(starter.tags), `starter ${starter.id} tags should be frozen`);
    assert.equal(starter.apiStyle, "proxy");
    assert.equal(
      FORBIDDEN_DOM_SINK_RE.test(starter.js),
      false,
      `starter ${starter.id} JS must not contain forbidden DOM sinks`,
    );
    assert.equal(
      FORBIDDEN_DOM_SINK_RE.test(starter.html),
      false,
      `starter ${starter.id} HTML must not contain forbidden DOM sinks`,
    );
    const validated = validateIdeDemoInput(starter);
    assert.equal(validated.id, starter.id);
    assertValidModuleJs(starter.js, `starter:${starter.id}`);
  }

  const byId = new Map(IDE_DEMO_STARTERS.map((s) => [s.id, s]));
  assert.match(byId.get("dns-inspector").js, /window\.network\.dns\.lookup\("paul\.kinlan\.me"\)/);
  assert.match(byId.get("dns-inspector").js, /window\.api\.continuity\.readNetworkPath\(\)/);
  assert.match(byId.get("dns-inspector").js, /document\.createElement/);

  assert.match(byId.get("haptic-bpm-pad").js, /window\.api\.haptics\.pulse\("alignment"\)/);
  assert.match(byId.get("haptic-bpm-pad").js, /window\.api\.heartRate/);
  assert.match(byId.get("haptic-bpm-pad").js, /window\.api\.thermal/);

  assert.match(byId.get("ambient-focus-timer").js, /window\.api\.ambientLight/);
  assert.match(byId.get("ambient-focus-timer").js, /window\.api\.presence/);

  assert.match(byId.get("desktop-build-hud").js, /window\.api\.desktopShell\.setDockProgress/);
  assert.match(byId.get("desktop-build-hud").js, /window\.api\.accelerator\.readBudget\(\)/);

  assert.match(byId.get("local-ai-scratchpad").js, /window\.api\.localVision\.analyzeText/);
  assert.match(byId.get("local-ai-scratchpad").js, /window\.api\.fileWorkspace\.writeSampleFile/);
});

test("validateIdeDemoInput enforces strict slugs, apiStyle, 64KB field caps, and zero DOM sinks", () => {
  const valid = validateIdeDemoInput({
    id: "my-demo-1",
    title: "My Demo",
    description: "Safe demo",
    apiStyle: "spec",
    specHtml: '<script type="text/spec" data-mount="navigator.demo" data-transport="pure-js" data-format="webidl">interface Demo {};</script>',
    html: "<div id='out'></div>",
    css: "body { margin: 0; }",
    js: "document.getElementById('out').textContent = 'ok';",
  });
  assert.equal(valid.id, "my-demo-1");
  assert.equal(valid.apiStyle, "spec");

  for (const badId of ["", "UpperCase", "-leading", "has space", "../escape", "a/b", "a\\b", "a".repeat(65)]) {
    assert.throws(() =>
      validateIdeDemoInput({
        id: badId,
        title: "Bad",
        html: "",
        css: "",
        js: "",
      }),
    );
  }

  assert.throws(
    () =>
      validateIdeDemoInput({
        id: "bad-style",
        title: "Bad Style",
        apiStyle: "graphql",
        html: "",
        css: "",
        js: "",
      }),
    (err) => err.code === "InvalidApiStyle",
  );

  const overCap = "x".repeat(IDE_DEMO_MAX_FIELD_BYTES + 1);
  for (const field of ["html", "css", "js"]) {
    assert.throws(
      () =>
        validateIdeDemoInput({
          id: "oversized",
          title: "Oversized",
          apiStyle: "proxy",
          html: "",
          css: "",
          js: "",
          [field]: overCap,
        }),
      (err) => err.code === "FieldTooLarge",
    );
  }

  for (const badSnippet of [
    "el.innerHTML = '<p>bad</p>';",
    "el.outerHTML = '<div>bad</div>';",
    "el.insertAdjacentHTML('beforeend', '<span>bad</span>');",
  ]) {
    assert.throws(
      () =>
        validateIdeDemoInput({
          id: "bad-sink",
          title: "Bad Sink",
          apiStyle: "proxy",
          html: "",
          css: "",
          js: badSnippet,
        }),
      (err) => err.code === "ForbiddenDomSink",
    );
  }
});

test("generateIdeDemo mock mode supports proxy & spec styles, DNS/custom prompts, and live hot-registered host-* schemas", async () => {
  const router = new TransportRouter({ autoConsent: true });

  // Hot-register host-dns-lookup and a custom host-* transport on the live router
  router.transports.set("host-dns-lookup", {
    name: "host-dns-lookup",
    schemaVersion: 1,
    description: "Bounded host DNS record resolver (A, AAAA, TXT, MX).",
    schemaText:
      'call("host-dns-lookup", "lookup", { hostname: string, recordType?: "A"|"AAAA"|"TXT"|"MX" }) -> Promise<object>',
    async call() {
      return { hostname: "paul.kinlan.me", recordType: "A", records: ["93.184.216.34"] };
    },
  });

  router.transports.set("host-widget-meter", {
    name: "host-widget-meter",
    schemaVersion: 1,
    description: "Measures quantized host widget queue depth and throughput.",
    schemaText: 'call("host-widget-meter", "readWidgetMetrics", {}) -> Promise<{ depth: number }>',
    async call() {
      return { depth: 4 };
    },
  });

  const cleanEnv = {};

  // 1. DNS prompt in proxy mode
  const dnsProxy = await generateIdeDemo({
    prompt: "Build a DNS record lookup inspector for domains",
    apiStyle: "proxy",
    router,
    llmOptions: { mock: true },
    env: cleanEnv,
  });
  assert.equal(dnsProxy.provider, "mock");
  assert.equal(dnsProxy.demo.apiStyle, "proxy");
  assert.equal(dnsProxy.demo.specHtml, "");
  assert.ok(dnsProxy.hostTransports.includes("host-dns-lookup"));
  assert.ok(dnsProxy.hostTransports.includes("host-widget-meter"));
  assert.ok(dnsProxy.matchedTransports.includes("host-dns-lookup"));
  assert.match(dnsProxy.demo.js, /window\.network\.dns\.lookup/);
  assert.equal(FORBIDDEN_DOM_SINK_RE.test(dnsProxy.demo.js), false);
  assertValidModuleJs(dnsProxy.demo.js, "dns-proxy");

  // 2. DNS prompt in spec mode
  const dnsSpec = await generateIdeDemo({
    prompt: "Create a DNS resolver using WebIDL spec mode",
    apiStyle: "spec",
    router,
    llmOptions: { mock: true },
    env: cleanEnv,
  });
  assert.equal(dnsSpec.demo.apiStyle, "spec");
  assert.match(dnsSpec.demo.specHtml, /<script type="text\/spec"/);
  assert.match(dnsSpec.demo.specHtml, /data-transport="host-dns-lookup"/);
  assert.equal(FORBIDDEN_DOM_SINK_RE.test(dnsSpec.demo.js), false);
  assertValidModuleJs(dnsSpec.demo.js, "dns-spec");

  // 3. Hot-registered custom host-* transport visibility (proxy + spec)
  const customHostProxy = await generateIdeDemo({
    prompt: "Inspect host-widget-meter throughput live",
    apiStyle: "proxy",
    router,
    llmOptions: { mock: true },
    env: cleanEnv,
  });
  assert.deepEqual(customHostProxy.matchedTransports, ["host-widget-meter"]);
  assert.match(customHostProxy.demo.js, /host-widget-meter/);
  assert.match(customHostProxy.demo.js, /readWidgetMetrics/);
  assert.equal(FORBIDDEN_DOM_SINK_RE.test(customHostProxy.demo.js), false);
  assertValidModuleJs(customHostProxy.demo.js, "custom-host-proxy");

  const customHostSpec = await generateIdeDemo({
    prompt: "Monitor host-widget-meter metrics",
    apiStyle: "spec",
    router,
    llmOptions: { mock: true },
    env: cleanEnv,
  });
  assert.equal(customHostSpec.demo.apiStyle, "spec");
  assert.match(customHostSpec.demo.specHtml, /data-transport="host-widget-meter"/);
  assert.match(customHostSpec.demo.specHtml, /readWidgetMetrics/);
  assertValidModuleJs(customHostSpec.demo.js, "custom-host-spec");

  // 4. Generic custom prompt (no API key in env -> automatic offline mock fallback)
  const customGeneric = await generateIdeDemo({
    prompt: "Solar telemetry console for rooftop inverters",
    apiStyle: "proxy",
    router,
    env: cleanEnv,
  });
  assert.equal(customGeneric.provider, "mock");
  assert.match(customGeneric.demo.id, /solar-telemetry/);
  assert.match(customGeneric.demo.html, /Solar telemetry console/i);
  assert.match(customGeneric.demo.js, /host-widget-meter/);
  assert.equal(FORBIDDEN_DOM_SINK_RE.test(customGeneric.demo.js), false);
  assertValidModuleJs(customGeneric.demo.js, "custom-generic");

  // 5. All remaining keyword categories (proxy + spec) pass validation & JS syntax check
  for (const prompt of [
    "Build a haptic rhythm beat pad",
    "Adaptive ambient light focus timer with DND",
    "Desktop dock progress build HUD with hotkey",
    "Local AI vision OCR and text translation scratchpad",
  ]) {
    for (const apiStyle of ["proxy", "spec"]) {
      const res = await generateIdeDemo({
        prompt,
        apiStyle,
        router,
        llmOptions: { mock: true },
        env: cleanEnv,
      });
      assert.equal(res.demo.apiStyle, apiStyle);
      assert.equal(FORBIDDEN_DOM_SINK_RE.test(res.demo.js), false);
      if (apiStyle === "spec") {
        assert.match(res.demo.specHtml, /<script type="text\/spec"/);
      } else {
        assert.equal(res.demo.specHtml, "");
      }
      assertValidModuleJs(res.demo.js, `${res.demo.id}:${apiStyle}`);
    }
  }
});

test("Disk CRUD saves, lists, retrieves, deletes demos, rejects path traversal and innerHTML", () => {
  const dir = makeTempDir();
  try {
    assert.deepEqual(listIdeDemos(dir), []);
    assert.equal(getIdeDemo("missing-demo", dir), null);
    assert.equal(deleteIdeDemo("missing-demo", dir), false);

    const savedA = saveIdeDemo(
      {
        id: "alpha-demo",
        title: "Alpha Demo",
        description: "First saved demo",
        apiStyle: "proxy",
        html: "<main id='root'></main>",
        css: "body { color: #eee; }",
        js: "document.getElementById('root').textContent = 'alpha';",
      },
      dir,
    );
    assert.equal(savedA.id, "alpha-demo");
    assert.ok(typeof savedA.createdAt === "number");
    assert.ok(typeof savedA.updatedAt === "number");

    const savedB = saveIdeDemo(
      {
        id: "beta-demo",
        title: "Beta Demo",
        description: "Second saved demo",
        apiStyle: "spec",
        specHtml: '<script type="text/spec" data-mount="navigator.beta" data-transport="pure-js" data-format="webidl">interface Beta {};</script>',
        html: "<main id='beta'></main>",
        css: "",
        js: "document.getElementById('beta').textContent = 'beta';",
      },
      dir,
    );

    const fetchedA = getIdeDemo("alpha-demo", dir);
    assert.equal(fetchedA.title, "Alpha Demo");
    assert.equal(fetchedA.createdAt, savedA.createdAt);

    // Update preserves createdAt
    const updatedA = saveIdeDemo(
      {
        ...savedA,
        title: "Alpha Demo v2",
      },
      dir,
    );
    assert.equal(updatedA.createdAt, savedA.createdAt);
    assert.equal(updatedA.title, "Alpha Demo v2");

    const listed = listIdeDemos(dir);
    assert.equal(listed.length, 2);
    assert.deepEqual(
      listed.map((d) => d.id).sort(),
      ["alpha-demo", "beta-demo"],
    );
    assert.equal(savedB.id, "beta-demo");

    // Path traversal rejection across all CRUD functions
    for (const malicious of ["../outside", "../../etc/passwd", "nested/slug", "..\\win"]) {
      assert.throws(() => getIdeDemo(malicious, dir), (err) => err.code === "PathEscapeError");
      assert.throws(() => deleteIdeDemo(malicious, dir), (err) => err.code === "PathEscapeError");
      assert.throws(
        () =>
          saveIdeDemo(
            {
              id: malicious,
              title: "Escape",
              apiStyle: "proxy",
              html: "",
              css: "",
              js: "",
            },
            dir,
          ),
        (err) => err.code === "PathEscapeError",
      );
    }

    // Zero-innerHTML enforcement on saved demos
    assert.throws(
      () =>
        saveIdeDemo(
          {
            id: "xss-demo",
            title: "Unsafe Demo",
            apiStyle: "proxy",
            html: "<div id='x'></div>",
            css: "",
            js: "document.getElementById('x').innerHTML = '<b>unsafe</b>';",
          },
          dir,
        ),
      (err) => err.code === "ForbiddenDomSink",
    );
    assert.equal(getIdeDemo("xss-demo", dir), null);

    assert.equal(deleteIdeDemo("alpha-demo", dir), true);
    assert.equal(deleteIdeDemo("alpha-demo", dir), false);
    assert.equal(getIdeDemo("alpha-demo", dir), null);
    assert.equal(listIdeDemos(dir).length, 1);
  } finally {
    rmDirSafe(dir);
  }
});

test("exportStandaloneIdeHtml produces valid standalone HTML with head spec block and safe script/style escaping", () => {
  const htmlDoc = exportStandaloneIdeHtml({
    id: "export-check",
    title: 'Spec <Runtime> & "IDE"',
    description: "Standalone bundle check",
    apiStyle: "spec",
    specHtml:
      '<script type="text/spec" data-mount="navigator.exportCheck" data-transport="pure-js" data-format="webidl">\ninterface ExportCheck { Promise<object> ping(); };\n</script>',
    html: '<main><h1 id="heading">Hello</h1></main>',
    css: "/* </style> test */\nbody { margin: 0; }",
    js: 'const tag = "</script><script>alert(1)</script>";\ndocument.getElementById("heading").textContent = tag;',
  });

  assert.ok(htmlDoc.startsWith("<!doctype html>\n<html lang=\"en\">"));
  assert.match(htmlDoc, /<title>Spec &lt;Runtime&gt; &amp; &quot;IDE&quot;<\/title>/);

  const headSection = htmlDoc.slice(htmlDoc.indexOf("<head>"), htmlDoc.indexOf("</head>"));
  assert.match(headSection, /<script type="text\/spec" data-mount="navigator\.exportCheck"/);
  assert.equal(headSection.includes("/* </style> test */"), false);
  assert.ok(headSection.includes("<\\/style>"));

  const bodySection = htmlDoc.slice(htmlDoc.indexOf("<body>"), htmlDoc.indexOf("</body>"));
  assert.match(bodySection, /<script type="module">/);
  assert.ok(bodySection.includes('<\\/script><script>alert(1)<\\/script>'));
  // Ensure there is exactly one closing </script> tag in body (the real module close tag)
  const closingScriptTags = bodySection.match(/<\/script>/gi) || [];
  assert.equal(closingScriptTags.length, 1);

  // Proxy demo without specHtml omits text/spec block
  const proxyHtml = exportStandaloneIdeHtml(IDE_DEMO_STARTERS[0]);
  assert.equal(proxyHtml.includes('type="text/spec"'), false);
  assert.match(proxyHtml, /<script type="module">/);
});
