import { DEFAULT_ARTIFACTS_DIR, getCachedArtifact, putCachedArtifact } from "./cache.js";
import { synthesizeAndVerify, resolveProvider } from "./llm-bridge.js";
import { extractCapabilitySpecs, injectSynthesizedShims, sha256Hex } from "./spec-parser.js";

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
      }),
    );

    const t0 = Date.now();
    let cachedArtifact = useCache ? getCachedArtifact(artifactKey, cacheDir) : null;
    let cacheHit = Boolean(cachedArtifact?.code);

    if (!cachedArtifact) {
      const synth = await synthesizeAndVerify(spec, { router, llmOptions, env });
      cachedArtifact = {
        artifactKey,
        specHash: spec.specHash,
        mount: spec.mount,
        transport: spec.transport,
        format: spec.format,
        sourceKind: spec.sourceKind,
        integrity: spec.integrity,
        provider: synth.provider,
        model: synth.model,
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
      integrity: cachedArtifact.integrity,
      provider: cachedArtifact.provider,
      model: cachedArtifact.model,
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
