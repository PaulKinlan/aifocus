import { designWebApiForHfModel, inspectHfModel, searchHfCatalog } from "./hf-api-studio.js";
import { auditHostTransportSource, synthesizeHostTransport, verifyHostTransport } from "./host-synthesizer.js";
import { generateIdeDemo } from "./ide-builder.js";
import { draftWebIdlFromDescription } from "./idl-studio.js";
import { createModelInstance, resolveProvider, streamModelText, stripCodeFences } from "./llm-bridge.js";
import { designWebPrimitive } from "./surface-synthesizer.js";

const VALID_COPILOT_TASKS = new Set([
  "auto",
  "diagnose-fix",
  "build-suite",
  "spec-idl",
  "host-transport",
  "primitive",
  "demo-app",
  "hf-api",
]);

function makeCodedError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

export function classifyCopilotTask({ task = "auto", prompt = "", diagnosticId = "", diagnostic = null } = {}) {
  const cleanTask = String(task || "auto").trim().toLowerCase() || "auto";
  if (!VALID_COPILOT_TASKS.has(cleanTask)) {
    throw makeCodedError(
      TypeError,
      "InvalidCopilotTask",
      `Unsupported AI Assist task '${cleanTask}'. Expected one of: ${[...VALID_COPILOT_TASKS].join(", ")}`,
    );
  }
  if (cleanTask !== "auto") return cleanTask;
  if (diagnosticId || diagnostic) return "diagnose-fix";

  const p = String(prompt || "");
  if (/\b(fix|error|bug|cls|layout\s+shift|broken|failing|consent|timeout|refused|diagnos|heal)\b/i.test(p)) {
    return "diagnose-fix";
  }
  if (/\b(all\s+modes|full\s+suite|build\s+suite|every\s+variant|all\s+versions|proxy\s+and\s+idl)\b/i.test(p)) {
    return "build-suite";
  }
  if (/\b(host-|host\s+transport|ctx\.(dns|runAllowlistedCli|jailFs|readProcSys)|rpc\s+bridge)\b/i.test(p)) {
    return "host-transport";
  }
  if (/\b(css\s+layout|bento|masonry|paint\s+worklet|custom\s+element|elementinternals|css\.highlights?|html-in-canvas|dom\s+primitive)\b/i.test(p)) {
    return "primitive";
  }
  if (/\b(hugging\s*face|hf\s+model|transformers\.js|whisper|qwen|kokoro|onnx|embedding|object\s+detection|speech\s+to\s+text)\b/i.test(p)) {
    return "hf-api";
  }
  if (/\b(demo\s+app|mini-?app|live\s+app\s+ide|html\s+preview)\b/i.test(p)) {
    return "demo-app";
  }
  return "spec-idl";
}

function buildDeterministicDiagFix(diag, prompt, page) {
  if (!diag) {
    return {
      summary: "No active diagnostic event selected; run a capability or flush browser observers in Diagnostics to inspect live failures.",
      rootCause: prompt ? `Requested check for '${prompt}' on ${page || "/"}.` : "Diagnostics buffer is currently empty.",
      steps: [
        "Trigger the capability or reproduce the layout shift on the active page.",
        "Open Inspector -> Diagnostics and click Refresh / Flush to capture ReportingObserver and PerformanceObserver entries.",
        "Check Topbar Perms to verify whether the required host transport has origin consent.",
      ],
      code: [
        "// Verify transport permission status from browser console or JS Playground:",
        'const perms = await fetch("/api/permissions").then((r) => r.json());',
        "console.log(perms.autoConsent, perms.transports);",
      ].join("\n"),
      codeLang: "js",
      followUp: null,
    };
  }

  const steps = Array.isArray(diag.suggestedFixes) && diag.suggestedFixes.length
    ? [...diag.suggestedFixes]
    : ["Inspect the stack trace and declared WebIDL contract in Code or WebIDL Studio."];
  let code = "";
  let codeLang = "js";
  let followUp = null;

  if (/layout-shift|\bCLS\b/i.test(`${diag.code} ${diag.category} ${diag.message}`)) {
    codeLang = "css";
    code = [
      "/* Lock dynamic chrome dimensions to prevent vertical/horizontal shifts */",
      ".wb-topbar { flex-wrap: nowrap; block-size: var(--topbar-h); }",
      ".wb-status-strip { flex-wrap: nowrap; block-size: 40px; }",
      ".wb-timer-badge { min-inline-size: 5.5ch; font-variant-numeric: tabular-nums; }",
    ].join("\n");
  } else if (/ConsentDenied|ConsentRevoked/i.test(`${diag.code} ${diag.message}`)) {
    codeLang = "js";
    code = [
      `// Grant '${diag.transport}' for '${diag.origin || "this origin"}' via Permissions API`,
      'await fetch("/api/permissions", {',
      '  method: "POST",',
      '  headers: { "content-type": "application/json" },',
      `  body: JSON.stringify({ action: "grant", origin: ${JSON.stringify(diag.origin || "http://127.0.0.1")}, transport: ${JSON.stringify(diag.transport)} }),`,
      "});",
    ].join("\n");
    if (diag.transport) {
      followUp = {
        kind: "heal",
        label: `Grant ${diag.transport}`,
        actionKind: "grant-consent",
        transport: diag.transport,
        origin: diag.origin || "",
      };
    }
  } else if (/UnknownTransport|CapabilityUnavailableError/i.test(`${diag.code} ${diag.message}`)) {
    followUp = {
      kind: "open-url",
      label: "Open Host Builder",
      href: `/os-capabilities.html?tab=builder&idea=${encodeURIComponent(diag.transport || diag.message || "")}`,
    };
    code = [
      "// Synthesize a host-* transport or bind an existing registered transport:",
      `// Missing target: ${diag.transport || diag.mount || diag.message}`,
    ].join("\n");
  } else if (/UserActivationRequired/i.test(`${diag.code} ${diag.message}`)) {
    code = [
      "// Invoke user-activation-gated APIs synchronously inside a user event handler:",
      'button.addEventListener("click", async () => {',
      `  const res = await ${diag.mount || "navigator.haptics"}.pulse("alignment");`,
      "});",
    ].join("\n");
  } else {
    code = [
      `// Reproduction guard for ${diag.mount || diag.transport || "capability"}`,
      "try {",
      `  // Verify ${diag.mount || "target"} exists before invoking methods`,
      "} catch (err) {",
      '  console.error("Capability error:", err?.code || err?.name, err?.message);',
      "}",
    ].join("\n");
  }

  return {
    summary: `[${diag.code || diag.category}] ${diag.message}`,
    rootCause: diag.diagnosis || "Captured browser or transport error.",
    steps,
    code,
    codeLang,
    followUp,
  };
}

export async function runAiCopilot({
  task = "auto",
  prompt = "",
  page = "",
  diagnosticId = "",
  diagnostic = null,
  context = {},
  router = null,
  diagnosticsStore = null,
  llmOptions = {},
  env = process.env,
  savedIdlDir,
  runtimeTransportsDir,
  cacheDir,
  allowHostSynthesis = false,
  activityBus = null,
} = {}) {
  const resolvedTask = classifyCopilotTask({ task, prompt, diagnosticId, diagnostic });
  const cleanPrompt = String(prompt || "").trim();
  const targetDiag =
    diagnostic ||
    (diagnosticId && diagnosticsStore ? diagnosticsStore.getById(String(diagnosticId)) : null) ||
    (resolvedTask === "diagnose-fix" && diagnosticsStore ? diagnosticsStore.getSnapshot()?.events?.[0] || null : null);

  if (!cleanPrompt && !(resolvedTask === "diagnose-fix" && targetDiag)) {
    throw makeCodedError(TypeError, "MissingPrompt", "AI Assist requires a non-empty prompt (or a diagnosticId to inspect)");
  }

  const providerInfo = resolveProvider(env, llmOptions);
  const effectivePrompt = cleanPrompt || `Analyze and resolve diagnostic ${targetDiag?.code || ""}: ${targetDiag?.message || ""}`;

  if (resolvedTask === "diagnose-fix") {
    const base = buildDeterministicDiagFix(targetDiag, cleanPrompt, page);
    if (providerInfo.provider !== "mock" && (targetDiag || cleanPrompt)) {
      try {
        const model = createModelInstance(providerInfo, env);
        const raw = await streamModelText({
          model,
          instructions: [
            "You debug Spec Runtime browser WebIDL shims, CSS/layout diagnostics, and Node Host Transports.",
            "Use plain, direct technical language. Return ONLY valid JSON (no markdown fences) with keys:",
            "  summary (1-sentence diagnosis), rootCause (1-2 sentences), steps (array of 2-4 concrete actions), code (short patch or snippet), codeLang ('js' | 'css' | 'webidl').",
          ].join("\n"),
          messages: [
            {
              role: "user",
              content: JSON.stringify({
                page: page || targetDiag?.page || "/",
                userRequest: cleanPrompt,
                diagnostic: targetDiag
                  ? {
                      code: targetDiag.code,
                      category: targetDiag.category,
                      source: targetDiag.source,
                      message: targetDiag.message,
                      transport: targetDiag.transport,
                      mount: targetDiag.mount,
                      stack: targetDiag.stack,
                      diagnosis: targetDiag.diagnosis,
                    }
                  : null,
                registeredTransports: router ? router.listTransports() : [],
              }),
            },
          ],
        });
        const parsed = JSON.parse(stripCodeFences(raw));
        if (parsed && typeof parsed === "object" && typeof parsed.summary === "string") {
          return {
            ok: true,
            task: "diagnose-fix",
            provider: providerInfo.provider,
            model: providerInfo.model,
            summary: parsed.summary,
            rootCause: String(parsed.rootCause || base.rootCause),
            steps: Array.isArray(parsed.steps) && parsed.steps.length ? parsed.steps.map(String) : base.steps,
            code: typeof parsed.code === "string" && parsed.code.trim() ? parsed.code : base.code,
            codeLang: ["js", "css", "webidl", "html"].includes(parsed.codeLang) ? parsed.codeLang : base.codeLang,
            followUp: base.followUp,
          };
        }
      } catch {}
    }
    return {
      ok: true,
      task: "diagnose-fix",
      provider: providerInfo.provider,
      model: providerInfo.model,
      ...base,
    };
  }

  if (resolvedTask === "spec-idl") {
    const res = await draftWebIdlFromDescription({
      prompt: effectivePrompt,
      transportHint: String(context?.transport || "auto"),
      router,
      llmOptions,
      env,
      activityBus,
    });
    return {
      ok: true,
      task: "spec-idl",
      provider: res.provider,
      model: res.model,
      summary: `Drafted ${res.draft.mount} WebIDL contract (${res.draft.transport}). ${res.rationale}`.trim(),
      steps: [
        "Click Open in WebIDL Studio to edit parameters and test live methods.",
        res.needsNewHostTransport
          ? `Optional: generate host transport '${res.suggestedHostIdea || res.draft.slug}' in Host Builder.`
          : `Uses registered transport '${res.draft.transport}'.`,
      ],
      code: res.draft.idl,
      codeLang: "webidl",
      draft: res.draft,
      studioImport: res.draft,
      openUrl: "/idl-studio.html?import=session",
    };
  }

  if (resolvedTask === "build-suite") {
    const res = await draftWebIdlFromDescription({
      prompt: effectivePrompt,
      router,
      llmOptions,
      env,
      activityBus,
    });
    return {
      ok: true,
      task: "build-suite",
      provider: res.provider,
      model: res.model,
      summary: `Prepared full-suite blueprint for '${res.draft.mount}' (Inline WebIDL, Inline Prose, External SRI <link>, Lazy Proxy <link rel="spec">, Zero-Spec Proxy, and Demo).`,
      steps: [
        "Open Start Here -> Build to generate and play all 5 formats + Host Transport side by side.",
        `Target mount: ${res.draft.mount} (transport: ${res.draft.transport}).`,
      ],
      code: res.draft.idl,
      codeLang: "webidl",
      studioImport: res.draft,
      openUrl: `/build.html?prompt=${encodeURIComponent(effectivePrompt)}`,
    };
  }

  if (resolvedTask === "host-transport") {
    const synth = await synthesizeHostTransport({
      description: effectivePrompt,
      webidl: typeof context?.webidl === "string" ? context.webidl : "",
      llmOptions,
      env,
    });
    const audit = auditHostTransportSource(synth.manifest.code);
    const verification = await verifyHostTransport(synth.manifest);
    return {
      ok: true,
      task: "host-transport",
      provider: providerInfo.provider,
      model: providerInfo.model,
      summary: `Drafted '${synth.manifest.name}' over audited ctx.* primitives (audit=${audit.ok ? "PASS" : "FAIL"}, 3-OS verify=${verification.ok ? "PASS" : "FAIL"}).`,
      steps: [
        "Inspect the ctx.* RPC implementation below.",
        allowHostSynthesis
          ? "Open Host Builder to review, approve, and hot-mount this transport live."
          : "Launch with --allow-host-synthesis (or approve in UI) to hot-mount into TransportRouter.",
      ],
      code: synth.manifest.code,
      codeLang: "js",
      manifest: synth.manifest,
      audit,
      verification,
      openUrl: `/os-capabilities.html?tab=builder&idea=${encodeURIComponent(effectivePrompt)}`,
    };
  }

  if (resolvedTask === "primitive") {
    const designed = await designWebPrimitive({
      prompt: effectivePrompt,
      track: typeof context?.track === "string" ? context.track : "auto",
      llmOptions,
      env,
      activityBus,
    });
    const prim = designed.primitive;
    return {
      ok: true,
      task: "primitive",
      provider: designed.provider,
      model: designed.model,
      summary: `Designed ${prim.track} primitive '${prim.title}' on ${prim.substrate}.`,
      steps: [
        "Open Primitives & Canvas Lab to adjust live CSS custom properties and preview in Chrome.",
        `Limitations: ${prim.limitations}`,
      ],
      code: prim.js,
      codeLang: "js",
      primitive: prim,
      openUrl: "/primitive-lab.html",
    };
  }

  if (resolvedTask === "demo-app") {
    const generated = await generateIdeDemo({
      prompt: effectivePrompt,
      apiStyle: context?.apiStyle === "spec" ? "spec" : "proxy",
      specContext: context?.specContext || null,
      router,
      llmOptions,
      env,
    });
    return {
      ok: true,
      task: "demo-app",
      provider: generated.provider,
      model: generated.model,
      summary: `Generated interactive Live App IDE demo '${generated.demo.title}' (zero forbidden DOM sinks).`,
      steps: [
        "Open Live App IDE (/window-api.html) to edit HTML/CSS/JS and inspect live console + iframe output.",
      ],
      code: generated.demo.js,
      codeLang: "js",
      demo: generated.demo,
      openUrl: `/window-api.html`,
    };
  }

  // "hf-api"
  const search = searchHfCatalog({ query: effectivePrompt, limit: 3 });
  const topHit = (search.models && search.models[0]) || searchHfCatalog({ query: "", limit: 1 }).models[0];
  const inspected = await inspectHfModel(topHit.hfId, { offline: true });
  const designed = await designWebApiForHfModel({
    modelMeta: inspected,
    runtimeMode: "simulated",
    customGoal: effectivePrompt,
    llmOptions,
    env,
  });
  return {
    ok: true,
    task: "hf-api",
    provider: providerInfo.provider,
    model: inspected.hfId,
    summary: `Mapped Hugging Face model '${inspected.hfId}' (${inspected.task}) -> WebIDL API at ${designed.design.mount}.`,
    steps: [
      "Open HF Model -> API Studio to switch between simulated inference and live Transformers.js (WebGPU/WASM).",
      "Export or customize the typed WebIDL contract directly in WebIDL Studio.",
    ],
    code: designed.design.idl,
    codeLang: "webidl",
    modelMeta: inspected,
    design: designed.design,
    studioImport: designed.design,
    openUrl: `/hf-api-studio.html`,
  };
}
