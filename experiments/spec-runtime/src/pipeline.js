import { planApiBindingMock, discoverApi } from "./api-discovery.js";
import { DEFAULT_ARTIFACTS_DIR, getCachedArtifact, putCachedArtifact } from "./cache.js";
import { resolveProvider, synthesizeAndVerify } from "./llm-bridge.js";
import { buildLazySpecProxyScript } from "./proxy-shells.js";
import { extractCapabilitySpecs, extractSpecDigestFromHtml, injectSynthesizedShims, sha256Hex, verifySriIntegrity } from "./spec-parser.js";

export function computeEagerArtifactKey(spec, transportSchema, providerInfo) {
  return sha256Hex(
    JSON.stringify({
      specHash: spec.specHash,
      transport: spec.transport,
      schemaVersion: transportSchema?.schemaVersion ?? null,
      provider: providerInfo.provider,
      model: providerInfo.model,
      googleApi: providerInfo.googleApi || null,
    }),
  );
}

export async function processHtmlDocument({
  html,
  url = "http://127.0.0.1/",
  fetchSpec,
  router,
  llmOptions = {},
  env = process.env,
  useCache = true,
  cacheDir = DEFAULT_ARTIFACTS_DIR,
  activityBus = null,
} = {}) {
  const start = Date.now();
  const specs = await extractCapabilitySpecs(html, { baseUrl: url, fetchSpec });
  if (!specs.length) {
    return { html, specs: [], artifacts: [], totalMs: Date.now() - start };
  }

  const providerInfo = resolveProvider(env, llmOptions);
  const results = await Promise.all(
    specs.map(async (spec) => {
      if (spec.mode === "lazy-proxy") {
        if (spec.transport && !router.getTransportSchema(spec.transport)) {
          throw new Error(`Page requested unknown transport '${spec.transport}' for ${spec.mount}`);
        }
        const lazyJob = activityBus?.createJob({
          kind: "lazy-proxy-shell",
          mount: spec.mount,
          transport: spec.transport || "auto",
          format: spec.format,
          provider: providerInfo.provider,
          model: providerInfo.model,
          googleApi: providerInfo.googleApi,
          url,
          message: `Parsing <link rel="spec"> for ${spec.mount}`,
        });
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
        lazyJob?.stage("install", `Mounted lazy Proxy shell at ${spec.mount} (0ms load cost; deferred until invocation)`);
        lazyJob?.complete({ status: "complete", cached: false, code, provenance });
        return {
          injection: { artifactKey, spec, code, provenance },
          provenance,
        };
      }

      const job = activityBus?.createJob({
        kind: "eager-spec",
        mount: spec.mount,
        transport: spec.transport,
        format: spec.format,
        provider: providerInfo.provider,
        model: providerInfo.model,
        googleApi: providerInfo.googleApi,
        url,
        message: `Parsed ${spec.sourceKind} (${spec.format}) for ${spec.mount}`,
      });

      try {
        const transportSchema = router.getTransportSchema(spec.transport);
        if (!transportSchema) {
          throw new Error(`Page requested unknown transport '${spec.transport}' for ${spec.mount}`);
        }
        const artifactKey = computeEagerArtifactKey(spec, transportSchema, providerInfo);

        const t0 = Date.now();
        job?.stage("cache-check", useCache ? `Checking artifact cache ${artifactKey.slice(0, 12)}...` : "Cache bypassed (--no-cache)");
        let cachedArtifact = useCache ? getCachedArtifact(artifactKey, cacheDir) : null;
        const cacheHit = Boolean(cachedArtifact?.code);

        if (!cachedArtifact) {
          const synth = await synthesizeAndVerify(spec, { router, llmOptions, env, job });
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
        } else {
          job?.stage("cache-hit", `Loaded verified shim from cache (${cachedArtifact.provider}/${cachedArtifact.model})`);
          job?.codeDelta(cachedArtifact.code, 1);
          if (cachedArtifact.verification) job?.verify(cachedArtifact.verification, 1);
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

        job?.stage("install", `Injecting verified shim for ${spec.mount} into HTML response`);
        job?.complete({ status: "complete", cached: cacheHit, code: cachedArtifact.code, provenance });
        return {
          injection: { artifactKey, spec, code: cachedArtifact.code, provenance },
          provenance,
        };
      } catch (err) {
        job?.fail(err);
        throw err;
      }
    }),
  );

  const injections = results.map((r) => r.injection);
  const artifacts = results.map((r) => r.provenance);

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
  activityBus = null,
} = {}) {
  if (!specMeta?.href || !specMeta?.mount) {
    throw new Error("materializeLazySpec requires specMeta.href and specMeta.mount");
  }
  if (typeof fetchSpec !== "function") {
    throw new Error("materializeLazySpec requires fetchSpec");
  }

  const t0 = Date.now();
  const providerInfo = resolveProvider(env, llmOptions);
  const job = activityBus?.createJob({
    kind: "lazy-proxy",
    mount: specMeta.mount,
    transport: specMeta.transport || "auto",
    format: specMeta.format || "spec-doc",
    provider: providerInfo.provider,
    model: providerInfo.model,
    googleApi: providerInfo.googleApi,
    url: specMeta.href,
    message: `Proxy trap triggered (${trigger?.kind || "call"}) — fetching ${specMeta.href}`,
  });

  try {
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

    const artifactKey = sha256Hex(JSON.stringify({
      specHash: spec.specHash,
      transport,
      schemaVersion: transportSchema.schemaVersion,
      provider: providerInfo.provider,
      model: providerInfo.model,
      googleApi: providerInfo.googleApi || null,
    }));

    job?.stage("cache-check", useCache ? `Checking cache ${artifactKey.slice(0, 12)}...` : "Cache bypassed (--no-cache)");
    let cachedArtifact = useCache ? getCachedArtifact(artifactKey, cacheDir) : null;
    const cacheHit = Boolean(cachedArtifact?.code);

    if (!cachedArtifact) {
      const synth = await synthesizeAndVerify(spec, { router, llmOptions, env, job });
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
    } else {
      job?.stage("cache-hit", `Loaded cached lazy spec (${cachedArtifact.provider}/${cachedArtifact.model})`);
      job?.codeDelta(cachedArtifact.code, 1);
      if (cachedArtifact.verification) job?.verify(cachedArtifact.verification, 1);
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

    job?.stage("install", `Evaluating ${spec.mount} into page execution context via CDP`);
    job?.complete({ status: "complete", cached: cacheHit, code: cachedArtifact.code, provenance });
    return {
      code: cachedArtifact.code,
      provenance,
      cached: cacheHit,
    };
  } catch (err) {
    job?.fail(err);
    throw err;
  }
}

export async function discoverAndMaterializeApi({
  request,
  router,
  llmOptions = {},
  env = process.env,
  useCache = true,
  cacheDir = DEFAULT_ARTIFACTS_DIR,
  activityBus = null,
} = {}) {
  if (!request?.path) {
    throw new Error("discoverAndMaterializeApi requires request.path");
  }
  const t0 = Date.now();
  const providerInfo = resolveProvider(env, llmOptions);
  const job = activityBus?.createJob({
    kind: "discover-api",
    mount: `window.api.${request.path}`,
    transport: "auto",
    format: "dynamic-proxy",
    provider: providerInfo.provider,
    model: providerInfo.model,
    googleApi: providerInfo.googleApi,
    message: `Intercepted unannounced call window.api.${request.path}`,
  });

  try {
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

    job?.stage("cache-check", useCache ? `Checking dynamic API cache ${artifactKey.slice(0, 12)}...` : "Cache bypassed (--no-cache)");
    const cachedArtifact = useCache ? getCachedArtifact(artifactKey, cacheDir) : null;
    if (cachedArtifact?.code && cachedArtifact?.plan) {
      const resolveMs = Date.now() - t0;
      const provenance = {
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
      };
      job?.plan(cachedArtifact.plan);
      job?.stage("cache-hit", `Loaded cached binding for window.api.${request.path}`);
      job?.codeDelta(cachedArtifact.code, 1);
      if (cachedArtifact.verification) job?.verify(cachedArtifact.verification, 1);
      job?.stage("install", `Installing cached window.api.${request.path}`);
      job?.complete({ status: "complete", cached: true, code: cachedArtifact.code, provenance });
      return {
        status: "materialized",
        plan: cachedArtifact.plan,
        code: cachedArtifact.code,
        provenance,
        cached: true,
      };
    }

    const res = await discoverApi({ request, router, llmOptions, env, job });
    const resolveMs = Date.now() - t0;

    if (res.status === "unsupported") {
      job?.complete({ status: "refused", cached: false, error: res.error, message: res.error });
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

    const provenance = {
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
    };

    job?.stage("install", `Installing verified window.api.${request.path} via CDP`);
    job?.complete({ status: "complete", cached: false, code: res.code, provenance });
    return {
      status: "materialized",
      plan: res.plan,
      code: res.code,
      provenance,
      cached: false,
    };
  } catch (err) {
    job?.fail(err);
    throw err;
  }
}
