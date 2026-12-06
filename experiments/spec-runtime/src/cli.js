import { createActivityBus } from "./activity-bus.js";
import { buildAllHelpers } from "./build-helpers.js";
import { launchSpecBrowser } from "./cdp-harness.js";
import { attachCliReporter } from "./cli-reporter.js";
import { createDefaultOriginTrialConfig, startDemoServer } from "./demo-server.js";
import { DEFAULT_RUNTIME_TRANSPORTS_DIR } from "./host-primitives.js";
import {
  auditHostTransportSource,
  compileRuntimeTransport,
  listRuntimeTransportManifests,
  verifyHostTransport,
} from "./host-synthesizer.js";
import { detectAvailableProviders, MODEL_CATALOG, resolveProvider } from "./llm-bridge.js";
import { validateTargetOrigin } from "./surface-synthesizer.js";
import { TransportRouter } from "./transports/index.js";

function parseArgs(argv) {
  const autoGrantEnv = process.env.SPEC_AUTO_GRANT === "1";
  const allowHostEnv = process.env.SPEC_ALLOW_HOST_SYNTHESIS === "1";
  const opts = {
    mock: false,
    useCache: true,
    autoConsent: autoGrantEnv,
    grantBrowserPermissions: autoGrantEnv,
    allowHostSynthesis: allowHostEnv,
    noBrowser: false,
    allowRemoteSpecs: false,
    listModels: false,
    streamCode: false,
    provider: undefined,
    model: undefined,
    googleApi: undefined,
    port: 0,
    demo: "index",
    targetUrl: undefined,
    allowOrigins: [],
  };
  for (const arg of argv) {
    if (arg === "--mock") opts.mock = true;
    else if (arg === "--no-cache") opts.useCache = false;
    else if (arg === "--auto-consent") opts.autoConsent = true;
    else if (arg === "--auto-grant" || arg === "--grant-all-permissions") {
      opts.autoConsent = true;
      opts.grantBrowserPermissions = true;
    } else if (arg === "--allow-host-synthesis") opts.allowHostSynthesis = true;
    else if (arg === "--no-browser") opts.noBrowser = true;
    else if (arg === "--allow-remote-specs") opts.allowRemoteSpecs = true;
    else if (arg === "--list-models") opts.listModels = true;
    else if (arg === "--stream-code") opts.streamCode = true;
    else if (arg.startsWith("--provider=")) opts.provider = arg.slice("--provider=".length);
    else if (arg.startsWith("--model=")) opts.model = arg.slice("--model=".length);
    else if (arg.startsWith("--google-api=")) opts.googleApi = arg.slice("--google-api=".length);
    else if (arg.startsWith("--port=")) opts.port = Number(arg.slice("--port=".length)) || 0;
    else if (arg.startsWith("--demo=")) opts.demo = arg.slice("--demo=".length).replace(/[^a-z0-9-]/gi, "");
    else if (arg.startsWith("--target-url=")) opts.targetUrl = arg.slice("--target-url=".length);
    else if (arg.startsWith("--allow-origin=")) opts.allowOrigins.push(arg.slice("--allow-origin=".length));
  }
  return opts;
}

function printModelCatalog() {
  const detected = detectAvailableProviders(process.env);
  console.log("Supported providers and curated 2026 frontier models:\n");
  for (const [provider, entry] of Object.entries(MODEL_CATALOG)) {
    const keyState = entry.envKeys.length === 0
      ? "always available"
      : detected[provider]
        ? "key set"
        : `set ${entry.envKeys.join(" or ")}`;
    const apiNote = entry.defaultGoogleApi ? `, api=${entry.defaultGoogleApi}` : "";
    console.log(`${provider} (${entry.label}) [${keyState}${apiNote}] — default: ${entry.defaultModel}`);
    for (const m of entry.models) {
      const alias = m.alias ? ` (alias: --model=${m.alias})` : "";
      console.log(`  - ${m.id}${alias}: ${m.label}`);
    }
    console.log("");
  }
  console.log("Pass any arbitrary model ID with --model=<model-id> or switch live inside the browser.");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.listModels) {
    printModelCatalog();
    return;
  }

  const state = {
    provider: opts.provider,
    model: opts.model,
    googleApi: opts.googleApi,
    mock: opts.mock,
    useCache: opts.useCache,
  };
  const runtimeConfig = {
    get: () => ({ ...state }),
    update: (patch = {}) => {
      if (Object.prototype.hasOwnProperty.call(patch, "provider")) {
        state.provider = patch.provider || undefined;
        if (state.provider === "mock") state.mock = true;
        else if (state.provider) state.mock = false;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "model")) state.model = patch.model || undefined;
      if (Object.prototype.hasOwnProperty.call(patch, "googleApi")) state.googleApi = patch.googleApi || undefined;
      if (Object.prototype.hasOwnProperty.call(patch, "mock")) state.mock = Boolean(patch.mock);
      if (Object.prototype.hasOwnProperty.call(patch, "useCache")) state.useCache = Boolean(patch.useCache);
      return { ...state };
    },
  };

  const extraAllowedOrigins = [];
  let initialTargetOrigin = null;
  let initialTargetUrl = null;
  if (opts.targetUrl) {
    const validatedTarget = validateTargetOrigin(opts.targetUrl);
    initialTargetOrigin = validatedTarget.origin;
    initialTargetUrl = validatedTarget.url;
    extraAllowedOrigins.push(validatedTarget.origin);
  }
  for (const rawOrigin of opts.allowOrigins) {
    const validatedOrigin = validateTargetOrigin(rawOrigin);
    extraAllowedOrigins.push(validatedOrigin.origin);
  }

  const originTrialConfig = createDefaultOriginTrialConfig({
    targetOrigin: initialTargetOrigin,
    targetUrl: initialTargetUrl,
  });

  const providerInfo = resolveProvider(process.env, runtimeConfig.get());
  const apiTag = providerInfo.googleApi ? ` api=${providerInfo.googleApi}` : "";
  console.log(
    `[spec-runtime] LLM backend: ${providerInfo.provider}/${providerInfo.model}${apiTag} (cache=${state.useCache}, autoConsent=${opts.autoConsent}, autoGrant=${opts.grantBrowserPermissions}, allowHostSynthesis=${opts.allowHostSynthesis})`,
  );
  if (initialTargetOrigin) {
    console.log(`[spec-runtime] Origin Trial target: ${initialTargetOrigin} (${initialTargetUrl})`);
  }

  const helperBuilds = buildAllHelpers();
  for (const h of helperBuilds) {
    console.log(h.ok ? `[spec-runtime] helper ${h.name} ready` : `[spec-runtime] helper ${h.name}: ${h.reason}`);
  }

  const activityBus = createActivityBus();
  const reporter = attachCliReporter(activityBus, { streamCode: opts.streamCode });

  const runtimeLog = [];
  const router = new TransportRouter({
    autoConsent: opts.autoConsent,
    onActivity: (evt) => activityBus.recordTransportEvent(evt),
    beforePrompt: () => reporter.pause(),
    afterPrompt: () => reporter.resume(),
  });

  if (opts.allowHostSynthesis) {
    const manifests = listRuntimeTransportManifests(DEFAULT_RUNTIME_TRANSPORTS_DIR);
    for (const manifest of manifests) {
      if (manifest.approved !== true) continue;
      try {
        const audit = auditHostTransportSource(manifest.code);
        if (!audit.ok) {
          console.log(`[spec-runtime] skipped runtime transport ${manifest.name}: static audit failed`);
          continue;
        }
        const verification = await verifyHostTransport(manifest);
        if (!verification.ok) {
          console.log(`[spec-runtime] skipped runtime transport ${manifest.name}: verification failed (${verification.error})`);
          continue;
        }
        const compiled = compileRuntimeTransport(manifest, { baseDir: DEFAULT_RUNTIME_TRANSPORTS_DIR });
        router.registerTransport(compiled, { runtimeSynthesized: true });
        console.log(`[spec-runtime] loaded runtime host transport ${manifest.name}`);
      } catch (err) {
        console.log(`[spec-runtime] skipped runtime transport ${manifest.name}: ${err?.message || err}`);
      }
    }
  }

  const { server, origin } = await startDemoServer({
    port: opts.port,
    allowHostSynthesis: opts.allowHostSynthesis,
    runtimeLog,
    runtimeConfig,
    originTrialConfig,
    router,
    activityBus,
  });
  const demoPath = opts.demo === "index" ? "/" : `/${opts.demo}.html`;
  const startUrl = initialTargetUrl || `${origin}${demoPath}`;
  console.log(`[spec-runtime] Demo server listening on ${origin}`);
  router.allowedOrigins = new Set([new URL(origin).origin, ...extraAllowedOrigins]);

  if (opts.noBrowser) {
    console.log(`[spec-runtime] --no-browser mode; open ${startUrl}`);
    return;
  }

  const launched = await launchSpecBrowser({
    origin,
    startUrl,
    router,
    llmOptions: runtimeConfig.get(),
    useCache: state.useCache,
    autoGrantPermissions: opts.grantBrowserPermissions,
    getOriginTrialConfig: () => originTrialConfig.get(),
    allowRemoteSpecs: opts.allowRemoteSpecs,
    getRuntimeConfig: () => runtimeConfig.get(),
    activityBus,
    onProvenance: (url, art) => runtimeLog.push({ url, ...art }),
  });

  const shutdown = async () => {
    reporter.stop();
    await launched.cleanup();
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  launched.browser.on("disconnected", () => {
    reporter.stop();
    router.closeAll();
    server.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("[spec-runtime] fatal:", err);
  process.exit(1);
});
