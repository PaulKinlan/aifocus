import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ALLOWED_DNS_RECORD_TYPES,
  ALLOWED_PROCSYS_PREFIXES,
  DEFAULT_RUNTIME_TRANSPORTS_DIR,
} from "./host-primitives.js";
import { listRuntimeTransportManifests } from "./host-synthesizer.js";
import { detectAvailableProviders, MODEL_CATALOG } from "./llm-bridge.js";
import { TransportRouter } from "./transports/index.js";

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = path.resolve(SRC_DIR, "..");
export const DEFAULT_DEMOS_DIR = path.join(PKG_ROOT, "demos");

export const HELP_TOPICS = Object.freeze([
  Object.freeze({
    name: "models",
    aliases: Object.freeze(["model", "llm", "providers", "provider"]),
    summary: "LLM providers, frontier models, aliases, cache, and code streaming",
  }),
  Object.freeze({
    name: "demos",
    aliases: Object.freeze(["demo", "pages", "workbench"]),
    summary: "Workbench & demo page slugs valid for --demo=<slug>",
  }),
  Object.freeze({
    name: "transports",
    aliases: Object.freeze(["transport", "os", "helpers"]),
    summary: "Two-half security split, 18 built-in transports, and 6 macOS Swift helpers",
  }),
  Object.freeze({
    name: "host-synthesis",
    aliases: Object.freeze(["host", "runtime-host", "synthesis"]),
    summary: "Opt-in modular runtime Node host synthesis (--allow-host-synthesis) & ctx.* primitives",
  }),
  Object.freeze({
    name: "security",
    aliases: Object.freeze(["permissions", "consent", "privacy", "boundaries"]),
    summary: "Consent prompts, --auto-consent vs --auto-grant, origin allowlists, and guardrails",
  }),
  Object.freeze({
    name: "origin-trial",
    aliases: Object.freeze(["origin", "origins", "target-url", "remote"]),
    summary: "Injecting verified specs into external/custom origins (--target-url, --allow-origin)",
  }),
  Object.freeze({
    name: "environment",
    aliases: Object.freeze(["env", "vars", "config"]),
    summary: "Environment variables read by Spec Runtime with live [set] / [unset] status",
  }),
  Object.freeze({
    name: "examples",
    aliases: Object.freeze(["recipes", "quickstart", "usage"]),
    summary: "Copy-pasteable command recipes for common prototyping workflows",
  }),
]);

export const DEMO_CATALOG = Object.freeze({
  index: { group: "Start Here", desc: "Overview, 'Prototype a Brand-New API' composer, and quick launchers" },
  about: { group: "Start Here", desc: "How It Works: Two-half architecture, Transports, and Host Synthesis" },
  build: { group: "Start Here", desc: "Describe any capability by text or speech to generate all 5 formats, host bridge, and live demo" },
  docs: { group: "Start Here", desc: "Full technical documentation covering WebIDL, DOM/CSS Primitives, Transports & AI" },
  transports: { group: "Reference & Comparison Demos", desc: "Searchable directory of all host transports, permissions & RPC schemas" },
  "idl-studio": { group: "Build New APIs", desc: "WebIDL API Studio (24 templates + AI Draft) + Runtime Host Builder + Code Editor" },
  "hf-api-studio": { group: "Build New APIs", desc: "Hugging Face / webai.show model -> typed WebIDL capability API studio" },
  "window-api": { group: "Build New APIs", desc: "Split-Pane Live App IDE, AI Demo Builder, and window.api.* scratchpad" },
  "os-capabilities": { group: "Build New APIs", desc: "Direct RPC + Proxy playground for OS Layers A–H, Win/Linux & Host Synthesis" },
  "primitive-lab": { group: "Build New APIs", desc: "Future CSS Layout/UI substrate (HTML-in-Canvas + Paint) & JS primitives" },
  "spec-labs": { group: "Build New APIs", desc: "7-tab Spec Engineering Labs (Faults, Interop, Bakeoff, Audit, Graduation, DX)" },
  "app-workout": { group: "Real-World Apps", desc: "Multi-spec Workout Coach (BLE HR + Haptics + Thermal + Audio + DX)" },
  "app-reader": { group: "Real-World Apps", desc: "Multi-spec SRI Focus Reader (Ambient Light + Presence + Display + Local AI)" },
  "app-ai-studio": { group: "Real-World Apps", desc: "Zero-spec Local AI & Compute Studio (Metal + Vision + Jailed Files)" },
  "app-desk-control": { group: "Real-World Apps", desc: "Zero-spec Desk Hub (mDNS + Intents + Hotkeys + Biometrics + Security Keys)" },
  "heart-rate": { group: "Reference & Comparison Demos", desc: "BLE GATT Heart Rate Monitor via inline WebIDL <script type=\"text/spec\">" },
  "heart-rate-proxy": { group: "Reference & Comparison Demos", desc: "BLE GATT Heart Rate via zero-spec window.api.heartRate Proxy" },
  "heart-rate-prose": { group: "Reference & Comparison Demos", desc: "BLE GATT Heart Rate via prose spec block" },
  haptics: { group: "Reference & Comparison Demos", desc: "macOS Taptic Engine haptics via inline WebIDL spec" },
  "haptics-proxy": { group: "Reference & Comparison Demos", desc: "macOS Taptic Engine haptics via zero-spec window.api.haptics Proxy" },
  thermal: { group: "Reference & Comparison Demos", desc: "macOS thermal pressure & battery telemetry via inline WebIDL spec" },
  "thermal-proxy": { group: "Reference & Comparison Demos", desc: "macOS thermal pressure via zero-spec window.api.thermal Proxy" },
  "ambient-light": { group: "Reference & Comparison Demos", desc: "Quantized ambient light via SRI-pinned <link rel=\"capability-spec\">" },
  "ambient-light-proxy": { group: "Reference & Comparison Demos", desc: "Quantized ambient light via zero-spec window.api.ambientLight Proxy" },
  "compute-pressure": { group: "Reference & Comparison Demos", desc: "W3C PressureObserver via lazy <link rel=\"spec\"> Proxy trap" },
  "compare-formats": { group: "Reference & Comparison Demos", desc: "Latency, SRI provenance, and assertion matrix across spec formats" },
  loading: { group: "Internal", desc: "Eager-synthesis navigation interstitial (internal route)" },
});

const ENV_VARS = Object.freeze([
  { name: "GEMINI_API_KEY", purpose: "Google Interactions / Gemini API key (selects provider=google)", secret: true },
  { name: "GOOGLE_GENERATIVE_AI_API_KEY", purpose: "Alternate Google AI SDK API key env var", secret: true },
  { name: "ANTHROPIC_API_KEY", purpose: "Anthropic API key (selects provider=anthropic when set)", secret: true },
  { name: "OPENAI_API_KEY", purpose: "OpenAI API key (selects provider=openai when set)", secret: true },
  { name: "GROQ_API_KEY", purpose: "Groq API key (selects provider=groq when set)", secret: true },
  { name: "OLLAMA_BASE_URL", purpose: "Local Ollama OpenAI-compatible base URL (default: http://127.0.0.1:11434/v1)", secret: false },
  { name: "OLLAMA_API_KEY", purpose: "Optional Ollama API key (defaults to 'ollama')", secret: true },
  { name: "SPEC_LLM_PROVIDER", purpose: "Override default provider (google | anthropic | openai | groq | ollama | mock)", secret: false },
  { name: "SPEC_LLM_MODEL", purpose: "Override default model ID or alias", secret: false },
  { name: "SPEC_GOOGLE_API", purpose: "Google endpoint mode: interactions (default) or generateContent", secret: false },
  { name: "SPEC_AUTO_GRANT", purpose: "Set to 1 to enable --auto-consent and Chromium permission auto-grant", secret: false },
  { name: "SPEC_ALLOW_HOST_SYNTHESIS", purpose: "Set to 1 to enable opt-in modular Runtime Host Synthesis", secret: false },
  { name: "SPEC_CHROME_FOR_TESTING", purpose: "Set to 1 to prefer Chrome for Testing binary discovery", secret: false },
  { name: "CHROME_FOR_TESTING_PATH", purpose: "Explicit path to Google Chrome for Testing binary", secret: false },
  { name: "CHROME_PATH", purpose: "Explicit path to Chrome/Chromium executable for Puppeteer CDP launch", secret: false },
]);

const GROUP_ORDER = [
  "Start Here",
  "Build New APIs",
  "Real-World Apps",
  "Reference & Comparison Demos",
  "Other Demos",
  "Internal",
];

function padRight(str, width) {
  return str.length >= width ? `${str} ` : str + " ".repeat(width - str.length);
}

function formatOptionRows(rows, colWidth = 34) {
  return rows
    .map(([flag, desc]) => `  ${padRight(flag, colWidth)}${desc}`)
    .join("\n");
}

function summarizeEnvState(env = process.env) {
  const detected = detectAvailableProviders(env);
  const activeProviders = Object.entries(detected)
    .filter(([name, ok]) => name !== "mock" && ok)
    .map(([name]) => name);
  const flags = [];
  if (env.SPEC_AUTO_GRANT === "1") flags.push("SPEC_AUTO_GRANT=1");
  if (env.SPEC_ALLOW_HOST_SYNTHESIS === "1") flags.push("SPEC_ALLOW_HOST_SYNTHESIS=1");
  if (env.SPEC_CHROME_FOR_TESTING === "1") flags.push("SPEC_CHROME_FOR_TESTING=1");
  if (env.CHROME_FOR_TESTING_PATH) flags.push("CHROME_FOR_TESTING_PATH=[set]");
  if (env.CHROME_PATH) flags.push("CHROME_PATH=[set]");
  return {
    providerSummary: activeProviders.length > 0
      ? `Detected key/endpoint for: ${activeProviders.join(", ")}`
      : "No LLM API key detected (auto-selects deterministic --mock unless configured)",
    flagsSummary: flags.length > 0 ? flags.join(", ") : "None active",
  };
}

export function resolveHelpTopic(rawTopic) {
  if (!rawTopic) return null;
  const clean = String(rawTopic).trim().toLowerCase();
  if (!clean) return null;
  if (clean === "all") return "all";
  for (const topic of HELP_TOPICS) {
    if (topic.name === clean || topic.aliases.includes(clean)) {
      return topic.name;
    }
  }
  return null;
}

export function getAvailableDemos(demosDir = DEFAULT_DEMOS_DIR) {
  let filenames = [];
  try {
    filenames = fs.readdirSync(demosDir)
      .filter((f) => f.endsWith(".html"))
      .sort();
  } catch {
    filenames = Object.keys(DEMO_CATALOG).map((slug) => `${slug}.html`);
  }

  return filenames.map((file) => {
    const slug = file.replace(/\.html$/, "");
    const meta = DEMO_CATALOG[slug];
    return {
      slug,
      urlPath: slug === "index" ? "/" : `/${slug}.html`,
      group: meta?.group || "Other Demos",
      desc: meta?.desc || `Demo page (${file})`,
    };
  });
}

export function formatMainHelp({ env = process.env } = {}) {
  const { providerSummary, flagsSummary } = summarizeEnvState(env);

  const lines = [
    "Spec Runtime CLI — CDP WebIDL & OS Capability Prototyping Workbench",
    "",
    "Starts the local demo server, builds/checks optional native helpers, attaches an",
    "Interceptium-style CDP proxy over Chrome, and synthesizes/verifies browser JS shims",
    "backed by scoped Node host transports.",
    "",
    "USAGE",
    "  node src/cli.js [options]",
    "  node src/cli.js --help [topic]          (or: -h [topic], --help=<topic>, help [topic])",
    "  node src/cli.js --list-models | --list-demos | --list-transports",
    "",
    "  Value flags accept either --flag=value or --flag value.",
    "",
    "QUICKSTART",
    "  node src/cli.js --mock                         Offline deterministic synthesis + Chrome",
    "  node src/cli.js --mock --auto-grant            Skip consent prompts & Chromium permission popups",
    "  node src/cli.js --mock --auto-grant --allow-host-synthesis",
    "                                                 Enable opt-in runtime Node host transport builder",
    "  GEMINI_API_KEY=... node src/cli.js --demo=window-api --stream-code",
    "                                                 Open Split-Pane IDE with live token streaming",
    "",
    "MODEL & SYNTHESIS OPTIONS",
    formatOptionRows([
      ["--mock", "Use offline deterministic synthesizer (no API calls)"],
      ["--provider=<name>", "LLM provider: google, anthropic, openai, groq, ollama, mock"],
      ["--model=<id|alias>", "Model ID or shortcut alias (see --list-models)"],
      ["--google-api=<mode>", "Google endpoint: interactions (default) or generateContent"],
      ["--no-cache", "Bypass disk artifact cache (.cache/artifacts/)"],
      ["--stream-code", "Stream raw synthesized JS tokens to stdout"],
    ]),
    "",
    "PERMISSIONS, CONSENT & HOST SYNTHESIS",
    formatOptionRows([
      ["--auto-consent", "Auto-approve host transport RPC calls (same origin)"],
      ["--auto-grant", "Enable --auto-consent + grant Chromium browser permissions"],
      ["--grant-all-permissions", "Alias for --auto-grant"],
      ["--allow-host-synthesis", "Enable opt-in modular Runtime Host Synthesis (/api/host-transports/*)"],
      ["--allow-remote-specs", "Allow fetching non-loopback remote capability spec URLs"],
    ]),
    "",
    "SERVER, BROWSER & TARGET ORIGIN",
    formatOptionRows([
      ["--demo=<slug>", "Initial demo page slug (default: index; see --list-demos)"],
      ["--port=<number>", "HTTP server port 0..65535 (default: 0 = ephemeral port)"],
      ["--chrome-for-testing", "Prefer Chrome for Testing binary (~/.cache/puppeteer/chrome/*); alias: --cft"],
      ["--open-workbench", "Open Workbench Live Stream tab (?inspector=stream) alongside target/demo"],
      ["--no-browser", "Start server + router only; print URL without launching Chrome"],
      ["--target-url=<url>", "Open and allowlist an external Origin Trial target URL"],
      ["--allow-origin=<origin>", "Allowlist an origin for transport RPC (repeatable)"],
    ]),
    "",
    "INSPECTION & HELP",
    formatOptionRows([
      ["-h, --help [topic]", "Show this help or a focused topic guide (see topics below)"],
      ["--list-models", "List supported providers, default frontier models, and aliases"],
      ["--list-demos", "List all demo page slugs valid for --demo=<slug>"],
      ["--list-transports", "List all 18 built-in transports and saved runtime host transports"],
    ]),
    "",
    "CURRENT ENVIRONMENT SNAPSHOT",
    `  Models:  ${providerSummary}`,
    `  Flags:   ${flagsSummary}`,
    "  Inspect every env var (names + [set]/[unset] only): node src/cli.js --help environment",
    "",
    "DETAILED HELP TOPICS (run: node src/cli.js --help <topic>)",
    formatOptionRows(
      [
        ...HELP_TOPICS.map((t) => [t.name, t.summary]),
        ["all", "Print all detailed topic guides in one combined reference"],
      ],
      22,
    ),
    "",
    "NPM SHORTCUTS (from experiments/spec-runtime/)",
    "  npm run demo | npm run demo:mock | npm run demo:workbench | npm run demo:local",
    "  npm start | npm run start:mock | npm run start:auto | npm run start:auto-host",
  ];

  return lines.join("\n");
}

export function formatDemoList({ demosDir = DEFAULT_DEMOS_DIR } = {}) {
  const demos = getAvailableDemos(demosDir);
  const byGroup = new Map();
  for (const d of demos) {
    if (!byGroup.has(d.group)) byGroup.set(d.group, []);
    byGroup.get(d.group).push(d);
  }

  const lines = [
    `Available Spec Runtime demo pages (${demos.length} HTML pages in demos/):`,
    "",
  ];

  for (const group of GROUP_ORDER) {
    const items = byGroup.get(group);
    if (!items || items.length === 0) continue;
    lines.push(`${group}:`);
    for (const item of items) {
      lines.push(`  ${padRight(item.slug, 24)}${padRight(item.urlPath, 27)}${item.desc}`);
    }
    lines.push("");
  }

  lines.push("Launch any demo directly:  node src/cli.js --mock --demo=<slug>");
  lines.push("Exclude '--demo' to open the front-door Start Here overview at '/'.");
  return lines.join("\n");
}

export function formatTransportList({ runtimeTransportsDir = DEFAULT_RUNTIME_TRANSPORTS_DIR } = {}) {
  const router = new TransportRouter();
  const builtins = router.listTransportSchemas();
  const manifests = listRuntimeTransportManifests(runtimeTransportsDir);

  const lines = [
    `Built-in audited host transports (${builtins.length}):`,
    "",
  ];

  for (const t of builtins) {
    lines.push(`  ${padRight(t.name, 26)}${padRight(`v${t.schemaVersion || 1}`, 5)}${t.description || ""}`);
  }

  lines.push("");
  lines.push(`Saved runtime host transports (${manifests.length} in .cache/runtime-transports/):`);
  if (manifests.length === 0) {
    lines.push("  (none saved yet — run with --allow-host-synthesis to create & approve custom host-* transports)");
  } else {
    for (const m of manifests) {
      const status = m.approved ? "approved" : "draft";
      lines.push(`  ${padRight(m.name, 26)}[${status}]  ${m.description || ""}`);
    }
  }

  lines.push("");
  lines.push("More details: node src/cli.js --help transports  |  node src/cli.js --help host-synthesis");
  return lines.join("\n");
}

function formatModelsTopic(env = process.env) {
  const detected = detectAvailableProviders(env);
  const providerRows = Object.entries(MODEL_CATALOG).map(([name, cfg]) => {
    const state = cfg.envKeys.length === 0
      ? "[always available]"
      : detected[name]
        ? "[key set]"
        : `[unset; expects ${cfg.envKeys.join(" or ")}]`;
    return [`${name} (${cfg.defaultModel})`, state];
  });

  return [
    "TOPIC: models — LLM Providers, Frontier Defaults, Cache & Streaming",
    "",
    "PROVIDER SELECTION ORDER",
    "  1. Explicit --mock flag or --provider=mock forces the offline deterministic synthesizer.",
    "  2. Otherwise --provider=<name> / SPEC_LLM_PROVIDER and --model=<id|alias> / SPEC_LLM_MODEL.",
    "  3. If omitted, Spec Runtime auto-detects keys in order: google -> anthropic -> openai -> groq -> ollama.",
    "  4. If no provider key or endpoint is set, Spec Runtime falls back cleanly to mock mode.",
    "",
    "DETECTED PROVIDERS IN CURRENT SHELL",
    formatOptionRows(providerRows, 36),
    "",
    "RELATED FLAGS",
    formatOptionRows([
      ["--list-models", "Print the full 2026 model catalog, aliases, and key status"],
      ["--google-api=interactions", "Default @ai-sdk/google Interactions API endpoint"],
      ["--google-api=generateContent", "Use standard Gemini generateContent API instead"],
      ["--no-cache", "Ignore cached verified shims in .cache/artifacts/ and re-synthesize"],
      ["--stream-code", "Echo raw generated JavaScript tokens to stdout while streaming"],
    ]),
    "",
    "LIVE SWITCHING IN THE BROWSER",
    "  Any running workbench page also includes the topbar Model Switcher (/api/config),",
    "  letting you switch provider/model or toggle disk caching without restarting Chrome.",
  ].join("\n");
}

function formatDemosTopic(demosDir) {
  return [
    "TOPIC: demos — Workbench & Demo Page Slugs (--demo=<slug>)",
    "",
    "ROUTING RULES",
    "  --demo=index (default) opens '/'. Any other slug opens '/<slug>.html'.",
    "  Values are sanitized to [a-z0-9-]. Navigation between all pages stays live in the sidebar.",
    "",
    formatDemoList({ demosDir }),
  ].join("\n");
}

function formatTransportsTopic(runtimeTransportsDir) {
  return [
    "TOPIC: transports — Two-Half Security Split, Built-In Transports & Swift Helpers",
    "",
    "ARCHITECTURE OVERVIEW",
    "  Browser half (untrusted):   Spec/WebIDL/Proxy JS shims synthesized at runtime inside Chrome.",
    "  Bridge:                     CDP Runtime.addBinding (window.__specRuntimeCall) or POST /api/transport-call.",
    "  Host half (trusted Node):   Scoped Transports that validate params, enforce consent, quantize/redact",
    "                              sensitive signals, and talk to hardware/OS APIs safely.",
    "",
    "MACOS SWIFT NATIVE HELPERS (helpers/ -> .cache/bin/)",
    "  Running 'npm run build-helpers' (also checked automatically on CLI startup on darwin) compiles:",
    "  - thermal.swift             (ProcessInfo thermalState)",
    "  - haptics.swift             (AppKit NSHapticFeedbackManager)",
    "  - ble-gatt.swift            (CoreBluetooth GATT peripheral/characteristic telemetry)",
    "  - macos-accelerator.swift   (Metal unified memory / GPU device metrics)",
    "  - macos-display.swift       (AppKit / CoreGraphics display geometry & HDR headroom)",
    "  - macos-vision.swift        (NaturalLanguage tokenizer/language/sentiment, 8 KB input cap)",
    "  On Windows/Linux or without helpers compiled, transports degrade gracefully or simulate telemetry.",
    "",
    formatTransportList({ runtimeTransportsDir }),
  ].join("\n");
}

function formatHostSynthesisTopic() {
  return [
    "TOPIC: host-synthesis — Opt-In Modular Runtime Host Synthesis (--allow-host-synthesis)",
    "",
    "WHY IT EXISTS",
    "  The 18 built-in transports cover curated OS capabilities, while prototyping brand-new OS ideas",
    "  often needs a small server-side capability (DNS lookup, battery CLI query, disk pressure, etc.)",
    "  that is not yet hard-coded in src/transports/.",
    "",
    "HOW TO ENABLE",
    "  node src/cli.js --mock --auto-grant --allow-host-synthesis",
    "  # or: SPEC_ALLOW_HOST_SYNTHESIS=1 node src/cli.js ...",
    "  Once enabled, open /os-capabilities.html (Tab 6: Build Host Transport) or /idl-studio.html,",
    "  or call /api/host-transports/*.",
    "",
    "SECURITY LIFECYCLE & CONSTRAINED ctx.* PRIMITIVES",
    "  Runtime-synthesized host modules run inside a Node VM without raw child_process/fs/net globals.",
    "  They receive only a frozen 'ctx' object:",
    `  - ctx.platform               OS flags (.os, .arch, .isDarwin, .isWin32, .isLinux)`,
    `  - ctx.runAllowlistedCli()    Execute strictly allowlisted read-only OS binaries (blocks shells/mutators)`,
    `  - ctx.readProcSys()          Read allowlisted /proc or /sys prefixes (${ALLOWED_PROCSYS_PREFIXES.join(", ")})`,
    `  - ctx.dns.lookup()           Resolve DNS records (${ALLOWED_DNS_RECORD_TYPES.join(", ")}) with hostname checks & timeout`,
    `  - ctx.jailFs / ctx.state     Origin/transport-jailed filesystem & JSON state inside .cache/runtime-transports/`,
    `  - ctx.crypto / ctx.quantize  Origin-scoped keys/attestation and coarse bucket quantization`,
    `  - ctx.requireUserActivation / ctx.enforceCooldown / ctx.redactNetworkPii`,
    "",
    "  Every module passes: 1) Static AST/token audit -> 2) 3-OS node:vm dry-run verification ->",
    "  3) Explicit human approval before hot-mounting into TransportRouter -> 4) Persistent manifest in",
    "  .cache/runtime-transports/ (approved manifests auto-load on future startups with --allow-host-synthesis).",
  ].join("\n");
}

function formatSecurityTopic() {
  return [
    "TOPIC: security — Consent Prompts, Permissions, Origin Allowlists & Guardrails",
    "",
    "CONSENT MODES",
    "  Default (Prompt mode):       Every (origin, transport) RPC pauses and displays the in-browser",
    "                               Consent Banner (and CLI prompt if TTY attached). You can Allow Once,",
    "                               enable Auto-Grant, Deny, or inspect/revoke grants in the topbar pill.",
    "  --auto-consent:              Auto-approves host TransportRouter calls for allowlisted origins.",
    "  --auto-grant:                Enables --auto-consent AND passes Chromium browser-level permission",
    "  (--grant-all-permissions)    overrides (e.g. notifications, sensors) at CDP launch.",
    "  SPEC_AUTO_GRANT=1:           Environment equivalent of --auto-grant.",
    "",
    "ORIGIN & SPEC LOADING BOUNDARIES",
    "  - Localhost loopback demo origin is always allowlisted.",
    "  - External origins require --allow-origin=<origin> or --target-url=<url> (only https: or loopback http:).",
    "  - Remote spec URLs (<link rel=\"spec\" href=\"https://...\">) are blocked by default; pass",
    "    --allow-remote-specs to permit fetching them (prefer SRI integrity=\"sha384-...\" pinning).",
    "  - Synthesized browser JS is syntax-verified and tested inside an isolated node:vm contract sandbox",
    "    before being injected into Chrome or written to .cache/artifacts/.",
    "",
    "BUILT-IN TRANSPORT GUARDRAILS",
    "  - Haptics rate-limited with 50 ms cooldown and requires transient userActivation.",
    "  - Ambient light & display HDR headroom are quantized to coarse privacy buckets.",
    "  - File workspace enforces PathEscapeError containment; desktop hotkeys block reserved OS shortcuts.",
    "  - Local AI vision enforces an 8,192-byte UTF-8 input cap and never sends data over the network.",
  ].join("\n");
}

function formatOriginTrialTopic() {
  return [
    "TOPIC: origin-trial — Injecting Verified Specs into External/Custom Origins",
    "",
    "FLAGS",
    "  --target-url=<url>           Initial page opened in Chrome instead of the local demo index.",
    "                               Automatically validates and allowlists that URL's origin.",
    "  --allow-origin=<origin>      Adds an additional origin allowed to invoke host Transports over CDP.",
    "                               May be passed multiple times.",
    "  --open-workbench             Also opens the local Workbench Live Stream tab alongside --target-url.",
    "  --chrome-for-testing         Prefer Chrome for Testing binary (~/.cache/puppeteer/chrome/*).",
    "  --allow-remote-specs         Required if the target page links to non-loopback capability spec URLs.",
    "",
    "SCHEME RULES",
    "  validateTargetOrigin() accepts https:// URLs and loopback http:// (127.0.0.1, localhost, [::1]).",
    "  file://, javascript:, data:, credentials in URLs, and non-loopback plaintext http:// are rejected.",
    "",
    "WORKFLOW TIP",
    "  You can configure an Origin Trial target without restarting via Spec Labs (/spec-labs.html),",
    "  or serve the decoupled external testbed apps (npm run serve:standalone on port 4173) and launch:",
    "  node src/cli.js --mock --auto-grant --target-url=http://127.0.0.1:4173/ --allow-origin=http://127.0.0.1:4173",
  ].join("\n");
}

function formatEnvironmentTopic(env = process.env) {
  const rows = ENV_VARS.map((v) => {
    const isSet = Boolean(env[v.name]);
    const state = isSet ? "[set]  " : "[unset]";
    return [`${v.name}`, `${state} ${v.purpose}`];
  });

  return [
    "TOPIC: environment — Environment Variables (Secret Values Are Never Printed)",
    "",
    formatOptionRows(rows, 30),
    "",
    "BOOLEAN ENV NOTES",
    "  SPEC_AUTO_GRANT=1 and SPEC_ALLOW_HOST_SYNTHESIS=1 treat only exact '1' as enabled.",
    "  CLI flags (--mock, --provider, --model, --google-api, --auto-grant, --allow-host-synthesis)",
    "  override defaults when explicitly provided.",
  ].join("\n");
}

function formatExamplesTopic() {
  return [
    "TOPIC: examples — Common Prototyping & Testing Recipes",
    "",
    "1. First run (offline deterministic mock, open Overview & How It Works):",
    "   node src/cli.js --mock",
    "",
    "2. Zero-friction prototyping (auto-grant permissions + enable runtime Node host synthesis):",
    "   node src/cli.js --mock --auto-grant --allow-host-synthesis",
    "",
    "3. Build & run live window.api.* mini-apps in the Split-Pane IDE:",
    "   GEMINI_API_KEY=... node src/cli.js --auto-grant --allow-host-synthesis --demo=window-api --stream-code",
    "",
    "4. Design a custom WebIDL API and hot-install its shim + host transport:",
    "   node src/cli.js --mock --auto-grant --allow-host-synthesis --demo=idl-studio",
    "",
    "5. Trial future CSS layout/paint ideas using HTML-in-Canvas + CSS Paint substrate:",
    "   node src/cli.js --mock --demo=primitive-lab",
    "",
    "6. Use a specific LLM provider/model alias via Google generateContent API:",
    "   GEMINI_API_KEY=... node src/cli.js --google-api=generateContent --model=carbon --demo=heart-rate",
    "   ANTHROPIC_API_KEY=... node src/cli.js --model=opus --demo=compute-pressure",
    "",
    "7. Run server-only on a fixed port (inspect UI in an existing browser or automated CI):",
    "   node src/cli.js --mock --auto-grant --no-browser --port=49631",
    "",
    "8. Test a capability against another local dev server or HTTPS origin:",
    "   node src/cli.js --mock --auto-grant --target-url=http://127.0.0.1:4173/",
    "",
    "9. Serve the 5 decoupled standalone web apps and synthesize capabilities dynamically via CDP:",
    "   npm run serve:standalone   # Serves standalone-apps/ on http://127.0.0.1:4173",
    "   npm run demo:local         # Launches Chrome for Testing + Workbench side-by-side on :4174",
    "",
    "10. Launch Chrome for Testing with public Workers demos + live Workbench side-by-side:",
    "   npm run demo               # Live LLM (Chrome for Testing, port 4174, ?inspector=stream)",
    "   npm run demo:mock          # Deterministic offline fallback against public Workers site",
  ].join("\n");
}

export function formatTopicHelp(
  rawTopic,
  { env = process.env, demosDir = DEFAULT_DEMOS_DIR, runtimeTransportsDir = DEFAULT_RUNTIME_TRANSPORTS_DIR } = {},
) {
  const topic = resolveHelpTopic(rawTopic);
  if (!topic) return null;

  const builders = {
    models: () => formatModelsTopic(env),
    demos: () => formatDemosTopic(demosDir),
    transports: () => formatTransportsTopic(runtimeTransportsDir),
    "host-synthesis": () => formatHostSynthesisTopic(),
    security: () => formatSecurityTopic(),
    "origin-trial": () => formatOriginTrialTopic(),
    environment: () => formatEnvironmentTopic(env),
    examples: () => formatExamplesTopic(),
  };

  if (topic === "all") {
    const sep = `\n${"-".repeat(78)}\n\n`;
    return [
      formatMainHelp({ env }),
      ...HELP_TOPICS.map((t) => builders[t.name]()),
    ].join(sep);
  }

  return builders[topic]();
}
