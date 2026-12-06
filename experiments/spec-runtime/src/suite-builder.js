import crypto from "node:crypto";
import { DEFAULT_ARTIFACTS_DIR } from "./cache.js";
import {
  ALLOWED_DNS_RECORD_TYPES,
  ALLOWED_PROCSYS_PREFIXES,
  DEFAULT_RUNTIME_TRANSPORTS_DIR,
  SAFE_CLI_ALLOWLIST,
} from "./host-primitives.js";
import {
  auditHostTransportSource,
  saveRuntimeTransportManifest,
  synthesizeHostTransport,
  verifyHostTransport,
} from "./host-synthesizer.js";
import { buildIdlSpecDemo, FORBIDDEN_DOM_SINK_RE } from "./ide-builder.js";
import {
  DEFAULT_SAVED_IDL_DIR,
  draftWebIdlFromDescription,
  saveIdlSpec,
  synthesizeCustomIdl,
  validateIdlSpecInput,
} from "./idl-studio.js";
import { createModelInstance, resolveProvider, streamModelText, stripCodeFences } from "./llm-bridge.js";

function computeSriSha384(text) {
  const b64 = crypto.createHash("sha384").update(String(text ?? ""), "utf8").digest("base64");
  return `sha384-${b64}`;
}

export function buildSuiteSystemPrompt(router = null) {
  const schemas = router ? router.listTransportSchemas() : [];
  const transportCatalogText = schemas.length
    ? schemas
        .map(
          (t) =>
            `- ${t.name} (v${t.schemaVersion || 1}): ${t.description || ""}\n  ${String(t.schemaText || "").split("\n").join("\n  ")}`,
        )
        .join("\n")
    : "- (no registered transports in router; use pure-js unless drafting a host-* bridge)";

  const cliBins = Object.entries(SAFE_CLI_ALLOWLIST)
    .map(([bin, flags]) => `${bin} (${Array.isArray(flags) ? flags.join(", ") : "strict"})`)
    .join("; ");

  return [
    "You architect proposed Web Capabilities inside Spec Runtime.",
    "",
    "1. TWO-HALF SECURITY ARCHITECTURE",
    "- Untrusted Chrome Renderer: Executes page JS alongside synthesized shims on navigator.* / window.* / window.api.*.",
    "  Never has direct filesystem, shell, or native OS library access.",
    "- CDP Bridge & node:vm Verifier: Intercepts specs/calls, checks WebIDL contract + assertion invariants in node:vm,",
    "  and caches verified shims keyed by spec digest, transport schema version, and model ID.",
    "- Trusted Node Host Process: Executes narrow permission-gated RPC verbs via TransportRouter.",
    "  Enforces origin allowlist, per-origin user consent, userActivation, cooldowns, path jails, and field redaction.",
    "",
    "2. AUDITED HOST PRIMITIVES (ctx.* for host-* bridges)",
    `- ctx.runAllowlistedCli(bin, args): Allowlisted binaries: ${cliBins}`,
    `- ctx.readProcSys(path): Read-only prefixes: ${ALLOWED_PROCSYS_PREFIXES.join(", ")}`,
    `- ctx.dns.lookup(hostname, rrtype): Allowed RR types: ${ALLOWED_DNS_RECORD_TYPES.join(", ")}`,
    "- ctx.jailFs: Workspace-jailed file operations blocking '..' traversal (PathEscapeError)",
    "- ctx.crypto: Origin-scoped ES256 keypair signing & SHA digests",
    "- ctx.quantize: Bucket clamping for anti-fingerprinting hardware metrics",
    "",
    "3. REGISTERED HOST TRANSPORTS",
    transportCatalogText,
    "",
    "4. ALL FIVE PLAYABLE INVOCATION MODES TO PRODUCE COHESIVELY",
    '- Mode A (Inline WebIDL): <script type="text/spec" data-mount="..." data-transport="..." data-format="webidl">...</script>',
    '- Mode B (Inline Prose): <script type="text/spec" data-mount="..." data-transport="..." data-format="prose">...</script>',
    '- Mode C (External SRI Link): <link rel="capability-spec" href="/specs/<slug>.spec" integrity="sha384-..." data-mount="..." data-transport="..." data-format="webidl">',
    '- Mode D (Lazy Spec Proxy): <link rel="spec" href="/specs/<slug>.spec.md" data-mount="..." data-transport="..." data-format="spec-doc">',
    "- Mode E (Zero-Spec Dynamic Proxy): window.api.<namespace>.<method>(...) with zero spec tags in HTML",
    "",
    "5. MANDATORY CONSTRAINTS",
    "- Zero innerHTML, outerHTML, or insertAdjacentHTML in any DOM snippet.",
    "- Enclose hardware/actuator mutations behind transient userActivation checks.",
    "- Include AbortSignal cancellation for streaming or watch() operations.",
  ].join("\n");
}

function buildDeterministicProseSpec({ draft, contract }) {
  const methodNames = (contract?.methods || []).map((m) => m.name);
  const attrNames = (contract?.attributes || []).map((a) => a.name);
  return [
    `Expose a ${draft.title} capability mounted at ${draft.mount}.`,
    draft.transport === "pure-js"
      ? "Implement behavior in browser JavaScript without host OS RPC."
      : `Route privileged host operations through the '${draft.transport}' transport with explicit error messages.`,
    attrNames.length ? `Readable state attributes: ${attrNames.join(", ")}.` : "",
    methodNames.length ? `Callable methods: ${methodNames.map((n) => `${n}()`).join(", ")}.` : "",
    draft.notes || "",
    "Validate arguments eagerly, clean up listeners/intervals on AbortSignal abort, and maintain steady telemetry state.",
  ]
    .filter(Boolean)
    .join(" ");
}

function buildDeterministicLazySpecMarkdown({ draft, proseSpec, contract }) {
  const methodsList = (contract?.methods || []).map((m) => `- \`${m.name}()\` -> Promise / structured result`).join("\n")
    || "- \`read()\` -> Promise<object>";
  return [
    `# ${draft.title}`,
    "",
    `- Mount: \`${draft.mount}\``,
    `- Transport: \`${draft.transport}\``,
    "",
    "## Summary",
    proseSpec,
    "",
    "## Interface Members",
    methodsList,
    "",
    "## WebIDL Reference",
    "```webidl",
    draft.idl.trim(),
    "```",
  ].join("\n");
}

function deriveProxyNamespace(mount) {
  const clean = String(mount || "navigator.capability").trim();
  const stripped = clean.replace(/^(?:navigator|window)\./, "");
  return stripped || "capability";
}

function buildDeterministicProxySnippet({ draft, contract }) {
  const ns = deriveProxyNamespace(draft.mount);
  const firstMethod = contract?.methods?.[0]?.name || "read";
  const callArgs = draft.sampleTest && /\(([^)]*)\)/.exec(draft.sampleTest)?.[1]
    ? /\(([^)]*)\)/.exec(draft.sampleTest)[1]
    : "";
  return [
    `// Zero <script type="text/spec"> tags required — window.api.* synthesizes on first invocation`,
    `const res = await window.api.${ns}.${firstMethod}(${callArgs});`,
    `console.log(${JSON.stringify(`${ns}.${firstMethod}:`)}, res);`,
    "return res;",
  ].join("\n");
}

function wrapFullHtmlPage({ title, headTag, scriptBody }) {
  const openScript = "<" + 'script type="module">';
  const closeScript = "</" + "script>";
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8">',
    `  <title>${title}</title>`,
    headTag ? `  ${headTag.split("\n").join("\n  ")}` : null,
    "</head>",
    "<body>",
    '  <pre id="out">Running...</pre>',
    `  ${openScript}`,
    ...scriptBody.split("\n").map((l) => `    ${l}`),
    `  ${closeScript}`,
    "</body>",
    "</html>",
  ]
    .filter((l) => l !== null)
    .join("\n");
}

export async function buildCapabilitySuite({
  prompt,
  preferredTransport = "auto",
  includeHostTransport = "auto",
  saveToStudio = false,
  router = null,
  llmOptions = {},
  env = process.env,
  cacheDir = DEFAULT_ARTIFACTS_DIR,
  savedIdlDir = DEFAULT_SAVED_IDL_DIR,
  runtimeTransportsDir = DEFAULT_RUNTIME_TRANSPORTS_DIR,
  allowHostSynthesis = false,
  activityBus = null,
} = {}) {
  const cleanPrompt = typeof prompt === "string" ? prompt.trim() : "";
  if (!cleanPrompt) {
    throw new TypeError("buildCapabilitySuite requires a non-empty prompt string");
  }
  if (cleanPrompt.length > 4000) {
    throw new TypeError("buildCapabilitySuite prompt exceeds 4000 characters");
  }

  const providerInfo = resolveProvider(env, llmOptions);
  const systemPrompt = buildSuiteSystemPrompt(router);

  // Stage 1: Draft validated WebIDL contract
  const drafted = await draftWebIdlFromDescription({
    prompt: cleanPrompt,
    transportHint: preferredTransport,
    router,
    llmOptions,
    env,
    activityBus,
  });
  const draft = drafted.draft;
  const contract = drafted.contract;

  // Stage 2: Draft & verify optional host-* bridge if requested or needed
  let hostTransport = null;
  const shouldBuildHost =
    includeHostTransport === true ||
    includeHostTransport === "true" ||
    (includeHostTransport === "auto" && drafted.needsNewHostTransport);

  if (shouldBuildHost) {
    const synthHost = await synthesizeHostTransport({
      description: drafted.suggestedHostIdea || cleanPrompt,
      webidl: draft.idl,
      llmOptions,
      env,
    });
    const audit = auditHostTransportSource(synthHost.manifest.code);
    const verification = await verifyHostTransport(synthHost.manifest);
    const savedManifest = saveRuntimeTransportManifest(
      {
        ...synthHost.manifest,
        approved: false,
        verified: Boolean(verification.ok),
        platformsVerified: Object.keys(verification.platformResults || {}).filter(
          (p) => verification.platformResults[p]?.ok,
        ),
      },
      runtimeTransportsDir,
    );
    hostTransport = {
      manifest: savedManifest,
      audit,
      verification,
      installed: Boolean(router?.getTransport?.(savedManifest.name)),
      allowHostSynthesis: Boolean(allowHostSynthesis),
    };
  }

  // Stage 3: Build prose, spec-doc markdown & proxy variants (with optional live LLM refinement)
  let proseSpec = buildDeterministicProseSpec({ draft, contract });
  let specMarkdown = buildDeterministicLazySpecMarkdown({ draft, proseSpec, contract });
  let proxyCallSnippet = buildDeterministicProxySnippet({ draft, contract });
  let architectureNotes = drafted.rationale || `Generated ${draft.mount} backed by '${draft.transport}'.`;

  if (providerInfo.provider !== "mock") {
    try {
      const model = createModelInstance(providerInfo, env);
      const rawText = await streamModelText({
        model,
        instructions: [
          systemPrompt,
          "",
          "Given the WebIDL contract below, return ONLY a valid JSON object (no markdown fences) with keys:",
          "  proseSpec (concise natural-language <script type='text/spec' data-format='prose'> specification),",
          "  specMarkdown (concise Markdown spec doc for <link rel='spec' data-format='spec-doc'> including WebIDL reference),",
          "  proxyCallSnippet (3-6 lines of async JS using window.api.<namespace>.<method>(...) returning a result),",
          "  architectureNotes (1-2 sentences explaining how the browser shim and host transport divide responsibility).",
        ].join("\n"),
        messages: [
          {
            role: "user",
            content: JSON.stringify({
              prompt: cleanPrompt,
              slug: draft.slug,
              title: draft.title,
              mount: draft.mount,
              transport: draft.transport,
              hostTransportName: hostTransport?.manifest?.name || null,
              idl: draft.idl,
            }),
          },
        ],
      });
      const parsed = JSON.parse(stripCodeFences(rawText));
      if (parsed && typeof parsed === "object") {
        if (typeof parsed.proseSpec === "string" && parsed.proseSpec.trim().length > 20) {
          proseSpec = parsed.proseSpec.trim();
        }
        if (typeof parsed.specMarkdown === "string" && parsed.specMarkdown.trim().length > 20) {
          specMarkdown = parsed.specMarkdown.trim();
        }
        if (typeof parsed.proxyCallSnippet === "string" && parsed.proxyCallSnippet.trim() && !FORBIDDEN_DOM_SINK_RE.test(parsed.proxyCallSnippet)) {
          proxyCallSnippet = parsed.proxyCallSnippet.trim();
        }
        if (typeof parsed.architectureNotes === "string" && parsed.architectureNotes.trim()) {
          architectureNotes = parsed.architectureNotes.trim();
        }
      }
    } catch {}
  }

  const openSpecTag = "<" + "script";
  const closeSpecTag = "</" + "script>";

  const effectiveTransportForDecl = hostTransport?.manifest?.name || draft.transport;
  const webidlBody = [draft.idl.trim(), draft.notes ? `\nBehavioral Spec:\n${draft.notes}` : ""].filter(Boolean).join("\n");
  const webidlTag = `${openSpecTag} type="text/spec"\n        data-mount="${draft.mount}"\n        data-transport="${effectiveTransportForDecl}"\n        data-format="webidl">\n${webidlBody}\n${closeSpecTag}`;
  const proseTag = `${openSpecTag} type="text/spec"\n        data-mount="${draft.mount}"\n        data-transport="${effectiveTransportForDecl}"\n        data-format="prose">\n${proseSpec}\n${closeSpecTag}`;

  const sriHref = `/specs/${draft.slug}.spec`;
  const sriSpecText = webidlBody;
  const sriIntegrity = computeSriSha384(sriSpecText);
  const sriLinkTag = `<link rel="capability-spec"\n      href="${sriHref}"\n      integrity="${sriIntegrity}"\n      data-mount="${draft.mount}"\n      data-transport="${effectiveTransportForDecl}"\n      data-format="webidl">`;

  const lazyHref = `/specs/${draft.slug}.spec.md`;
  const lazyLinkTag = `<link rel="spec"\n      href="${lazyHref}"\n      data-mount="${draft.mount}"\n      data-transport="${effectiveTransportForDecl}"\n      data-format="spec-doc">`;

  const variants = {
    webidl: {
      id: "webidl",
      label: "Inline WebIDL",
      format: "webidl",
      mount: draft.mount,
      transport: effectiveTransportForDecl,
      declaration: webidlTag,
      specText: webidlBody,
      fullHtml: wrapFullHtmlPage({ title: `${draft.title} (Inline WebIDL)`, headTag: webidlTag, scriptBody: draft.sampleTest }),
    },
    prose: {
      id: "prose",
      label: "Inline Prose",
      format: "prose",
      mount: draft.mount,
      transport: effectiveTransportForDecl,
      declaration: proseTag,
      specText: proseSpec,
      fullHtml: wrapFullHtmlPage({ title: `${draft.title} (Inline Prose)`, headTag: proseTag, scriptBody: draft.sampleTest }),
    },
    sriLink: {
      id: "sriLink",
      label: "SRI <link>",
      format: "webidl",
      mount: draft.mount,
      transport: effectiveTransportForDecl,
      href: sriHref,
      integrity: sriIntegrity,
      declaration: sriLinkTag,
      specText: sriSpecText,
      fullHtml: wrapFullHtmlPage({ title: `${draft.title} (External SRI Link)`, headTag: sriLinkTag, scriptBody: draft.sampleTest }),
    },
    lazySpec: {
      id: "lazySpec",
      label: "Lazy <link>",
      format: "spec-doc",
      mount: draft.mount,
      transport: effectiveTransportForDecl,
      href: lazyHref,
      declaration: lazyLinkTag,
      specText: specMarkdown,
      fullHtml: wrapFullHtmlPage({ title: `${draft.title} (Lazy Proxy <link>)`, headTag: lazyLinkTag, scriptBody: draft.sampleTest }),
    },
    proxy: {
      id: "proxy",
      label: "Zero-Spec Proxy",
      format: "proxy",
      mount: `window.api.${deriveProxyNamespace(draft.mount)}`,
      transport: effectiveTransportForDecl,
      declaration: `// Zero declarative tags in HTML <head> — calls window.api.${deriveProxyNamespace(draft.mount)}.* directly`,
      specText: proxyCallSnippet,
      fullHtml: wrapFullHtmlPage({ title: `${draft.title} (Zero-Spec window.api Proxy)`, headTag: null, scriptBody: proxyCallSnippet }),
    },
  };

  // Stage 4: Synthesize and verify the browser WebIDL shim in node:vm
  const routerHasTargetTransport =
    draft.transport === "auto" ||
    draft.transport === "pure-js" ||
    Boolean(router?.getTransport?.(draft.transport));
  const synthTransport = routerHasTargetTransport ? draft.transport : "pure-js";
  const synthSpecInput = validateIdlSpecInput(
    {
      ...draft,
      transport: synthTransport,
      slug: draft.slug,
      enabled: false,
    },
    router ? router.listTransports() : [],
  );

  let savedSpec = null;
  if (saveToStudio) {
    savedSpec = saveIdlSpec(synthSpecInput, savedIdlDir);
  }

  const synthRes = await synthesizeCustomIdl(
    savedSpec ? synthSpecInput : { ...synthSpecInput, slug: "" },
    {
      router,
      llmOptions,
      env,
      useCache: false,
      cacheDir,
      savedIdlDir,
      activityBus,
    },
  );

  // Stage 5: Generate zero-DOM-sink interactive demo app
  const demoBuilt = buildIdlSpecDemo({
    specContext: {
      ...synthSpecInput,
      transport: synthTransport,
    },
    prompt: cleanPrompt,
  });
  const demoObj = demoBuilt.demo;
  if (
    FORBIDDEN_DOM_SINK_RE.test(demoObj.js || "") ||
    FORBIDDEN_DOM_SINK_RE.test(demoObj.html || "")
  ) {
    throw new Error("Generated suite demo contains a forbidden DOM sink");
  }

  return {
    ok: true,
    provider: providerInfo.provider,
    model: providerInfo.model,
    systemPromptChars: systemPrompt.length,
    architectureNotes,
    meta: {
      slug: draft.slug,
      title: draft.title,
      mount: draft.mount,
      proxyMount: variants.proxy.mount,
      transport: synthTransport,
      recommendedHostTransport: hostTransport?.manifest?.name || effectiveTransportForDecl,
      needsNewHostTransport: Boolean(drafted.needsNewHostTransport),
      rationale: drafted.rationale || "",
    },
    contract,
    draft: synthSpecInput,
    variants,
    shim: {
      code: synthRes.code,
      verification: synthRes.verification,
      provenance: synthRes.provenance,
      resolvedTransports: synthRes.resolvedTransports,
    },
    hostTransport,
    demo: demoObj,
    savedSpec,
  };
}
