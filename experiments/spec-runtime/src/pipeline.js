import { planApiBindingMock, discoverApi } from "./api-discovery.js";
import { DEFAULT_ARTIFACTS_DIR, getCachedArtifact, putCachedArtifact } from "./cache.js";
import { resolveProvider, synthesizeAndVerify } from "./llm-bridge.js";
import { buildLazySpecProxyScript } from "./proxy-shells.js";
import { extractCapabilitySpecs, extractSpecDigestFromHtml, injectSynthesizedShims, sha256Hex, verifySriIntegrity } from "./spec-parser.js";

export async function processHtmlDocument({
  html,
  url = "http://127.0.0.1/",
  fetchSpec,
  router,
  llmOptions = {},
  env = process.env,
  useCache = true,
  cacheDir = DEFAULT_ARTIFACTS_DIR,
} = {}) {
  const start = Date.now();
  const specs = await extractCapabilitySpecs(html, { baseUrl: url, fetchSpec });
  if (!specs.length) {
    return { html, specs: [], artifacts: [], totalMs: Date.now() - start };
  }

  const providerInfo = resolveProvider(env, llmOptions);
  const injections = [];
  const artifacts = [];

  for (const spec of specs) {
    if (spec.mode === "lazy-proxy") {
      if (spec.transport && !router.getTransportSchema(spec.transport)) {
        throw new Error(`Page requested unknown transport '${spec.transport}' for ${spec.mount}`);
      }
      const artifactKey = `lazy-${spec.specHash.slice(0, 16)}`;
      const provenance = {
        artifactKey,
        specHash: spec.specHash,
        mount: spec.mount,
        transport: spec.transport || "auto",
        format: spec.format,
        sourceKind: spec.sourceKind,
        mode: "lazy-proxy",
        materialized: false,
        href: spec.href,
        integrity: spec.integrity,
        provider: providerInfo.provider,
        model: providerInfo.model,
        googleApi: providerInfo.googleApi,
        attempts: 0,
        verification: null,
        synthesisMs: 0,
        resolveMs: 0,
        cached: false,
        generatedAt: Date.now(),
      };
      const code = buildLazySpecProxyScript(spec, provenance);
      injections.push({ artifactKey, spec, code, provenance });
      artifacts.push(provenance);
      continue;
    }

    const transportSchema = router.getTransportSchema(spec.transport);
    if (!transportSchema) {
      throw new Error(`Page requested unknown transport '${spec.transport}' for ${spec.mount}`);
    }
    const artifactKey = sha256Hex(
      JSON.stringify({
        specHash: spec.specHash,
        transport: spec.transport,
        schemaVersion: transportSchema.schemaVersion,
        provider: providerInfo.provider,
        model: providerInfo.model,
        googleApi: providerInfo.googleApi || null,
      }),
    );

    const t0 = Date.now();
    let cachedArtifact = useCache ? getCachedArtifact(artifactKey, cacheDir) : null;
    const cacheHit = Boolean(cachedArtifact?.code);

    if (!cachedArtifact) {
      const synth = await synthesizeAndVerify(spec, { router, llmOptions, env });
      cachedArtifact = {
        artifactKey,
        specHash: spec.specHash,
        mount: spec.mount,
        transport: spec.transport,
        format: spec.format,
        sourceKind: spec.sourceKind,
        mode: spec.mode || "eager",
        integrity: spec.integrity,
        provider: synth.provider,
        model: synth.model,
        googleApi: providerInfo.googleApi || null,
        attempts: synth.attempts,
        verification: synth.verification,
        synthesisMs: synth.synthesisMs,
        generatedAt: Date.now(),
        code: synth.code,
      };
      if (useCache) putCachedArtifact(artifactKey, cachedArtifact, cacheDir);
    }

    const resolveMs = Date.now() - t0;
    const provenance = {
      artifactKey,
      specHash: cachedArtifact.specHash,
      mount: cachedArtifact.mount,
      transport: cachedArtifact.transport,
      format: cachedArtifact.format,
      sourceKind: cachedArtifact.sourceKind,
      mode: cachedArtifact.mode || "eager",
      materialized: true,
      integrity: cachedArtifact.integrity,
      provider: cachedArtifact.provider,
      model: cachedArtifact.model,
      googleApi: cachedArtifact.googleApi ?? null,
      attempts: cachedArtifact.attempts,
      verification: cachedArtifact.verification,
      synthesisMs: cachedArtifact.synthesisMs,
      resolveMs,
      cached: cacheHit,
      generatedAt: cachedArtifact.generatedAt,
    };

    injections.push({ artifactKey, spec, code: cachedArtifact.code, provenance });
    artifacts.push(provenance);
  }

  const transformedHtml = injectSynthesizedShims(html, injections);
  return {
    html: transformedHtml,
    specs,
    artifacts,
    totalMs: Date.now() - start,
  };
}

export async function materializeLazySpec({
  specMeta,
  trigger = {},
  fetchSpec,
  router,
  llmOptions = {},
  env = process.env,
  useCache = true,
  cacheDir = DEFAULT_ARTIFACTS_DIR,
} = {}) {
  if (!specMeta?.href || !specMeta?.mount) {
    throw new Error("materializeLazySpec requires specMeta.href and specMeta.mount");
  }
  if (typeof fetchSpec !== "function") {
    throw new Error("materializeLazySpec requires fetchSpec");
  }

  const t0 = Date.now();
  const rawText = String(await fetchSpec(specMeta.href));
  if (specMeta.integrity) {
    verifySriIntegrity(rawText, specMeta.integrity);
  }
  const specText = extractSpecDigestFromHtml(rawText);

  let transport = specMeta.transport || null;
  if (!transport) {
    const plan = planApiBindingMock(
      { path: specMeta.mount, callerContext: specText.slice(0, 2000), argShapes: [] },
      router.listTransportSchemas(),
    );
    transport = plan.matchedTransports?.[0] || null;
  }
  if (!transport) {
    throw new Error(`Could not resolve host transport for lazy spec ${specMeta.mount} (${specMeta.href})`);
  }
  const transportSchema = router.getTransportSchema(transport);
  if (!transportSchema) {
    throw new Error(`Lazy spec requested unknown transport '${transport}' for ${specMeta.mount}`);
  }

  const spec = {
    sourceKind: specMeta.sourceKind || "external-spec-proxy",
    mode: "lazy-proxy",
    mount: specMeta.mount,
    transport,
    format: specMeta.format || "spec-doc",
    text: specText,
    integrity: specMeta.integrity || null,
    href: specMeta.href,
    specHash: sha256Hex(JSON.stringify({
      mount: specMeta.mount,
      transport,
      format: specMeta.format || "spec-doc",
      integrity: specMeta.integrity || null,
      text: specText,
    })),
  };

  const providerInfo = resolveProvider(env, llmOptions);
  const artifactKey = sha256Hex(JSON.stringify({
    specHash: spec.specHash,
    transport,
    schemaVersion: transportSchema.schemaVersion,
    provider: providerInfo.provider,
    model: providerInfo.model,
    googleApi: providerInfo.googleApi || null,
  }));

  let cachedArtifact = useCache ? getCachedArtifact(artifactKey, cacheDir) : null;
  const cacheHit = Boolean(cachedArtifact?.code);

  if (!cachedArtifact) {
    const synth = await synthesizeAndVerify(spec, { router, llmOptions, env });
    cachedArtifact = {
      artifactKey,
      specHash: spec.specHash,
      mount: spec.mount,
      transport: spec.transport,
      format: spec.format,
      sourceKind: spec.sourceKind,
      mode: "lazy-proxy",
      href: spec.href,
      integrity: spec.integrity,
      provider: synth.provider,
      model: synth.model,
      googleApi: providerInfo.googleApi || null,
      attempts: synth.attempts,
      verification: synth.verification,
      synthesisMs: synth.synthesisMs,
      generatedAt: Date.now(),
      code: synth.code,
    };
    if (useCache) putCachedArtifact(artifactKey, cachedArtifact, cacheDir);
  }

  const resolveMs = Date.now() - t0;
  const provenance = {
    artifactKey,
    specHash: cachedArtifact.specHash,
    mount: cachedArtifact.mount,
    transport: cachedArtifact.transport,
    format: cachedArtifact.format,
    sourceKind: cachedArtifact.sourceKind,
    mode: "lazy-proxy",
    materialized: true,
    trigger,
    href: cachedArtifact.href,
    integrity: cachedArtifact.integrity,
    provider: cachedArtifact.provider,
    model: cachedArtifact.model,
    googleApi: cachedArtifact.googleApi ?? null,
    attempts: cachedArtifact.attempts,
    verification: cachedArtifact.verification,
    synthesisMs: cachedArtifact.synthesisMs,
    resolveMs,
    cached: cacheHit,
    generatedAt: cachedArtifact.generatedAt,
  };

  return {
    code: cachedArtifact.code,
    provenance,
    cached: cacheHit,
  };
}

export async function discoverAndMaterializeApi({
  request,
  router,
  llmOptions = {},
  env = process.env,
  useCache = true,
  cacheDir = DEFAULT_ARTIFACTS_DIR,
} = {}) {
  if (!request?.path) {
    throw new Error("discoverAndMaterializeApi requires request.path");
  }
  const t0 = Date.now();
  const providerInfo = resolveProvider(env, llmOptions);
  const transportVersions = router.listTransportSchemas().map((t) => `${t.name}@${t.schemaVersion}`);
  const specHash = sha256Hex(JSON.stringify({
    kind: "window-api",
    path: request.path,
    argShapes: request.argShapes || [],
    callerContextHash: sha256Hex(request.callerContext || ""),
  }));
  const artifactKey = sha256Hex(JSON.stringify({
    specHash,
    transportVersions,
    provider: providerInfo.provider,
    model: providerInfo.model,
    googleApi: providerInfo.googleApi || null,
  }));

  const cachedArtifact = useCache ? getCachedArtifact(artifactKey, cacheDir) : null;
  if (cachedArtifact?.code && cachedArtifact?.plan) {
    const resolveMs = Date.now() - t0;
    return {
      status: "materialized",
      plan: cachedArtifact.plan,
      code: cachedArtifact.code,
      provenance: {
        artifactKey,
        specHash,
        mount: `window.api.${request.path}`,
        transport: cachedArtifact.transport,
        format: "dynamic-proxy",
        sourceKind: "window-api-proxy",
        mode: "dynamic-proxy",
        materialized: true,
        plan: cachedArtifact.plan,
        provider: cachedArtifact.provider,
        model: cachedArtifact.model,
        googleApi: cachedArtifact.googleApi ?? null,
        attempts: cachedArtifact.attempts,
        verification: cachedArtifact.verification,
        synthesisMs: cachedArtifact.synthesisMs,
        resolveMs,
        cached: true,
        generatedAt: cachedArtifact.generatedAt,
      },
      cached: true,
    };
  }

  const res = await discoverApi({ request, router, llmOptions, env });
  const resolveMs = Date.now() - t0;

  if (res.status === "unsupported") {
    return {
      status: "unsupported",
      plan: res.plan,
      error: res.error,
      provenance: null,
      cached: false,
      resolveMs,
    };
  }

  const transportLabel = res.plan.matchedTransports.length
    ? res.plan.matchedTransports.join("+")
    : "pure-js";

  const record = {
    artifactKey,
    specHash,
    mount: `window.api.${request.path}`,
    transport: transportLabel,
    format: "dynamic-proxy",
    sourceKind: "window-api-proxy",
    mode: "dynamic-proxy",
    materialized: true,
    plan: res.plan,
    provider: res.provider,
    model: res.model,
    googleApi: providerInfo.googleApi || null,
    attempts: res.attempts,
    verification: res.verification,
    synthesisMs: res.synthesisMs,
    generatedAt: Date.now(),
    code: res.code,
  };
  if (useCache) putCachedArtifact(artifactKey, record, cacheDir);

  return {
    status: "materialized",
    plan: res.plan,
    code: res.code,
    provenance: {
      artifactKey,
      specHash,
      mount: record.mount,
      transport: record.transport,
      format: record.format,
      sourceKind: record.sourceKind,
      mode: record.mode,
      materialized: true,
      plan: record.plan,
      provider: record.provider,
      model: record.model,
      googleApi: record.googleApi,
      attempts: record.attempts,
      verification: record.verification,
      synthesisMs: record.synthesisMs,
      resolveMs,
      cached: false,
      generatedAt: record.generatedAt,
    },
    cached: false,
  };
}
