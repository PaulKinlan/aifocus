import path from "node:path";
import { fileURLToPath } from "node:url";
import { createActivityBus } from "./activity-bus.js";
import { buildAllHelpers } from "./build-helpers.js";
import { launchSpecBrowser } from "./cdp-harness.js";
import {
  formatDemoList,
  formatMainHelp,
  formatTopicHelp,
  formatTransportList,
  HELP_TOPICS,
} from "./cli-help.js";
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

function normalizeGoogleApiOption(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "interactions") return "interactions";
  if (s === "generatecontent" || s === "generate-content") return "generateContent";
  return null;
}

export function parseArgs(argv, env = process.env) {
  const autoGrantEnv = env.SPEC_AUTO_GRANT === "1";
  const allowHostEnv = env.SPEC_ALLOW_HOST_SYNTHESIS === "1";
  const opts = {
    help: false,
    helpTopic: null,
    mock: false,
    useCache: true,
    autoConsent: autoGrantEnv,
    grantBrowserPermissions: autoGrantEnv,
    allowHostSynthesis: allowHostEnv,
    noBrowser: false,
    allowRemoteSpecs: false,
    chromeForTesting: env.SPEC_CHROME_FOR_TESTING === "1",
    openWorkbench: false,
    listModels: false,
    listDemos: false,
    listTransports: false,
    streamCode: false,
    provider: undefined,
    model: undefined,
    googleApi: undefined,
    port: 0,
    demo: "index",
    targetUrl: undefined,
    allowOrigins: [],
    errors: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);

    const takeValue = (flagName) => {
      if (arg.startsWith(`${flagName}=`)) {
        const val = arg.slice(flagName.length + 1);
        if (!val) {
          opts.errors.push(`Missing value for ${flagName}=`);
          return { ok: false, value: "" };
        }
        return { ok: true, value: val };
      }
      if (arg === flagName) {
        const next = i + 1 < argv.length ? String(argv[i + 1]) : "";
        if (!next || next.startsWith("-")) {
          opts.errors.push(`Missing value for ${flagName}`);
          return { ok: false, value: "" };
        }
        i += 1;
        return { ok: true, value: next };
      }
      return null;
    };

    if (arg === "--help" || arg === "-h" || (i === 0 && arg === "help")) {
      opts.help = true;
      const next = i + 1 < argv.length ? String(argv[i + 1]) : "";
      if (next && !next.startsWith("-") && !opts.helpTopic) {
        opts.helpTopic = next;
        i += 1;
      }
      continue;
    }

    if (arg.startsWith("--help=") || arg.startsWith("-h=")) {
      const prefixLen = arg.startsWith("--help=") ? "--help=".length : "-h=".length;
      const topic = arg.slice(prefixLen).trim();
      if (!topic) {
        opts.errors.push(`Missing topic after ${arg}`);
      } else {
        opts.help = true;
        opts.helpTopic = topic;
      }
      continue;
    }

    if (arg === "--mock") opts.mock = true;
    else if (arg === "--no-cache") opts.useCache = false;
    else if (arg === "--auto-consent") opts.autoConsent = true;
    else if (arg === "--auto-grant" || arg === "--grant-all-permissions") {
      opts.autoConsent = true;
      opts.grantBrowserPermissions = true;
    } else if (arg === "--allow-host-synthesis") opts.allowHostSynthesis = true;
    else if (arg === "--no-browser") opts.noBrowser = true;
    else if (arg === "--allow-remote-specs") opts.allowRemoteSpecs = true;
    else if (arg === "--chrome-for-testing" || arg === "--cft") opts.chromeForTesting = true;
    else if (arg === "--open-workbench") opts.openWorkbench = true;
    else if (arg === "--list-models") opts.listModels = true;
    else if (arg === "--list-demos") opts.listDemos = true;
    else if (arg === "--list-transports") opts.listTransports = true;
    else if (arg === "--stream-code") opts.streamCode = true;
    else {
      const providerVal = takeValue("--provider");
      if (providerVal) {
        if (providerVal.ok) opts.provider = providerVal.value;
        continue;
      }
      const modelVal = takeValue("--model");
      if (modelVal) {
        if (modelVal.ok) opts.model = modelVal.value;
        continue;
      }
      const googleApiVal = takeValue("--google-api");
      if (googleApiVal) {
        if (googleApiVal.ok) {
          const normalized = normalizeGoogleApiOption(googleApiVal.value);
          if (!normalized) {
            opts.errors.push(`Invalid --google-api value '${googleApiVal.value}': expected 'interactions' or 'generateContent'`);
          } else {
            opts.googleApi = normalized;
          }
        }
        continue;
      }
      const portVal = takeValue("--port");
      if (portVal) {
        if (portVal.ok) {
          const num = Number(portVal.value);
          if (!Number.isInteger(num) || num < 0 || num > 65535) {
            opts.errors.push(`Invalid --port value '${portVal.value}': expected integer 0..65535`);
          } else {
            opts.port = num;
          }
        }
        continue;
      }
      const demoVal = takeValue("--demo");
      if (demoVal) {
        if (demoVal.ok) {
          const clean = demoVal.value.replace(/^\//, "").replace(/\.html$/i, "").replace(/[^a-z0-9-]/gi, "");
          if (!clean) {
            opts.errors.push(`Invalid --demo value '${demoVal.value}': expected a demo slug (see --list-demos)`);
          } else {
            opts.demo = clean;
          }
        }
        continue;
      }
      const targetUrlVal = takeValue("--target-url");
      if (targetUrlVal) {
        if (targetUrlVal.ok) opts.targetUrl = targetUrlVal.value;
        continue;
      }
      const allowOriginVal = takeValue("--allow-origin");
      if (allowOriginVal) {
        if (allowOriginVal.ok) opts.allowOrigins.push(allowOriginVal.value);
        continue;
      }

      if (arg.startsWith("-")) {
        opts.errors.push(`Unknown option: ${arg}`);
      } else {
        opts.errors.push(`Unexpected argument: ${arg}`);
      }
    }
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

export async function main() {
  const opts = parseArgs(process.argv.slice(2), process.env);

  if (opts.help) {
    if (opts.helpTopic) {
      const topicText = formatTopicHelp(opts.helpTopic, { env: process.env });
      if (!topicText) {
        process.stderr.write(
          `Unknown help topic: ${opts.helpTopic}\nAvailable topics: ${HELP_TOPICS.map((t) => t.name).join(", ")}, all\nRun 'node src/cli.js --help' for the full overview.\n`,
        );
        process.exit(2);
      }
      console.log(topicText);
      return;
    }
    console.log(formatMainHelp({ env: process.env }));
    return;
  }

  if (opts.errors.length > 0) {
    for (const msg of opts.errors) {
      process.stderr.write(`Error: ${msg}\n`);
    }
    process.stderr.write("Run 'node src/cli.js --help' to see available options and topics.\n");
    process.exit(2);
  }

  if (opts.listModels) {
    printModelCatalog();
    return;
  }
  if (opts.listDemos) {
    console.log(formatDemoList());
    return;
  }
  if (opts.listTransports) {
    console.log(formatTransportList());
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

  let serverInfo;
  try {
    serverInfo = await startDemoServer({
      port: opts.port,
      allowHostSynthesis: opts.allowHostSynthesis,
      runtimeLog,
      runtimeConfig,
      originTrialConfig,
      router,
      activityBus,
    });
  } catch (err) {
    if (err?.code === "EADDRINUSE") {
      process.stderr.write(
        `[spec-runtime] Port ${opts.port} is already in use. Stop the existing server or pass --port=0 for an automatic port.\n`,
      );
      process.exit(1);
    }
    throw err;
  }
  const { server, origin } = serverInfo;
  const demoPath = opts.demo === "index" ? "/" : `/${opts.demo}.html`;
  const workbenchUrl = `${origin}/?inspector=stream`;
  const startUrl = initialTargetUrl
    || (opts.openWorkbench ? `${origin}${demoPath}?inspector=stream` : `${origin}${demoPath}`);
  const secondaryUrls = opts.openWorkbench && initialTargetUrl ? [workbenchUrl] : [];
  console.log(`[spec-runtime] Demo server listening on ${origin}`);
  console.log(`[spec-runtime] Workbench URL: ${workbenchUrl}`);
  if (initialTargetUrl) {
    console.log(`[spec-runtime] Target URL:    ${initialTargetUrl}`);
  }
  router.allowedOrigins = new Set([new URL(origin).origin, ...extraAllowedOrigins]);

  if (opts.noBrowser) {
    console.log(`[spec-runtime] --no-browser mode; open ${startUrl}`);
    return;
  }

  const launched = await launchSpecBrowser({
    origin,
    startUrl,
    secondaryUrls,
    preferChromeForTesting: opts.chromeForTesting,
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

const isMainModule = Boolean(process.argv[1])
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  main().catch((err) => {
    console.error("[spec-runtime] fatal:", err);
    process.exit(1);
  });
}
