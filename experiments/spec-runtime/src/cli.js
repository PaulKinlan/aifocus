import { buildAllHelpers } from "./build-helpers.js";
import { launchSpecBrowser } from "./cdp-harness.js";
import { startDemoServer } from "./demo-server.js";
import { resolveProvider } from "./llm-bridge.js";
import { TransportRouter } from "./transports/index.js";

function parseArgs(argv) {
  const opts = {
    mock: false,
    useCache: true,
    autoConsent: false,
    noBrowser: false,
    allowRemoteSpecs: false,
    provider: undefined,
    model: undefined,
    port: 0,
    demo: "index",
  };
  for (const arg of argv) {
    if (arg === "--mock") opts.mock = true;
    else if (arg === "--no-cache") opts.useCache = false;
    else if (arg === "--auto-consent") opts.autoConsent = true;
    else if (arg === "--no-browser") opts.noBrowser = true;
    else if (arg === "--allow-remote-specs") opts.allowRemoteSpecs = true;
    else if (arg.startsWith("--provider=")) opts.provider = arg.slice("--provider=".length);
    else if (arg.startsWith("--model=")) opts.model = arg.slice("--model=".length);
    else if (arg.startsWith("--port=")) opts.port = Number(arg.slice("--port=".length)) || 0;
    else if (arg.startsWith("--demo=")) opts.demo = arg.slice("--demo=".length).replace(/[^a-z0-9-]/gi, "");
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const providerInfo = resolveProvider(process.env, opts);
  console.log(`[spec-runtime] LLM backend: ${providerInfo.provider}/${providerInfo.model} (cache=${opts.useCache}, autoConsent=${opts.autoConsent})`);

  const helperBuilds = buildAllHelpers();
  for (const h of helperBuilds) {
    console.log(h.ok ? `[spec-runtime] helper ${h.name} ready` : `[spec-runtime] helper ${h.name}: ${h.reason}`);
  }

  const runtimeLog = [];
  const { server, origin } = await startDemoServer({ port: opts.port, runtimeLog });
  const demoPath = opts.demo === "index" ? "/" : `/${opts.demo}.html`;
  const startUrl = `${origin}${demoPath}`;
  console.log(`[spec-runtime] Demo server listening on ${origin}`);

  const router = new TransportRouter({
    allowedOrigins: [origin],
    autoConsent: opts.autoConsent,
  });

  if (opts.noBrowser) {
    console.log(`[spec-runtime] --no-browser mode; open ${startUrl}`);
    return;
  }

  const launched = await launchSpecBrowser({
    origin,
    startUrl,
    router,
    llmOptions: opts,
    useCache: opts.useCache,
    allowRemoteSpecs: opts.allowRemoteSpecs,
    onProvenance: (url, art) => runtimeLog.push({ url, ...art }),
  });

  const shutdown = async () => {
    await launched.cleanup();
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  launched.browser.on("disconnected", () => {
    router.closeAll();
    server.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("[spec-runtime] fatal:", err);
  process.exit(1);
});
