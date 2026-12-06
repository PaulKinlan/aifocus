# Spec Runtime Experiment (Interceptium/CDP + Narrow Hardware Transports)

A local, runnable prototype implementing [06-runtime-capability-synthesis.md](../../docs/dev-trials/06-runtime-capability-synthesis.md) and [browserless.md](../../content/posts/browserless.md), powered by **Vercel AI SDK 7 (`ai@^7.0.173`, `@ai-sdk/*@^4.0`)**.

Pages declare missing capabilities using inert `<script type="text/spec">` blocks, SRI-pinned `<link rel="capability-spec" integrity="sha384-...">`, lazy `<link rel="spec" data-mount="window.PressureObserver">`, or zero-declaration calls to `window.api.*`. An Interceptium-style CDP proxy (`Fetch.enable` response hook + `Runtime.addBinding` + `Runtime.evaluate`) streams synthesis stages, reasoning deltas, and generated JS via Vercel AI SDK 7 `streamText()` to both the CLI terminal and an in-browser **Live Activity HUD** (`/api/events` SSE), alongside an interactive **Synthesis Model Switcher** (`/api/config`) and **Show Experiment Code** inspector (`/api/demo-source`).

## Quickstart

```bash
cd experiments/spec-runtime
npm install
npm run build-helpers
npm test

# List supported providers, frontier 2026 defaults, curated models, and aliases
node src/cli.js --list-models

# Launch all demos interactively in Chrome with offline deterministic synthesis
npm run start:mock

# Stream raw generated JavaScript tokens directly to the terminal as the model writes them
GEMINI_API_KEY=... node src/cli.js --stream-code --auto-consent --demo=heart-rate

# Or use lazy/dynamic Proxy demos and switch models live in the browser bar
node src/cli.js --mock --auto-consent --demo=compute-pressure
node src/cli.js --mock --auto-consent --demo=window-api

# Use frontier models (defaults to gemini-4-hydrogen via Google Interactions API)
GEMINI_API_KEY=... node src/cli.js --allow-remote-specs --demo=compute-pressure
GEMINI_API_KEY=... node src/cli.js --model=carbon --demo=window-api
GEMINI_API_KEY=... node src/cli.js --google-api=generateContent --model=flash-lite --demo=heart-rate

# Or pick Anthropic / OpenAI / Groq / Ollama
ANTHROPIC_API_KEY=... node src/cli.js --model=opus --demo=window-api
OPENAI_API_KEY=...    node src/cli.js --model=sol --demo=compare-formats
GROQ_API_KEY=...      node src/cli.js --demo=haptics
```

## Supported Providers & Model Selection

Set `--provider=<name>`, `--model=<alias-or-id>` (or `SPEC_LLM_PROVIDER` / `SPEC_LLM_MODEL`), switch live from the browser bar on any page, or export one of:
- `GEMINI_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` (`google`, default `gemini-4-hydrogen`, alias `hydrogen`; also `gemini-4-carbon` / `carbon`, `gemini-4-argon` / `argon`, `gemini-4-neon` / `neon`, `gemini-3.8-flash`, `gemini-3.5-flash-lite` / `flash-lite`). Uses `@ai-sdk/google` `.interactions(...)` by default (`--google-api=generateContent` overrides).
- `ANTHROPIC_API_KEY` (`anthropic`, default `claude-sonnet-5-5` / `sonnet`; also `claude-opus-5-5` / `opus`, `claude-fable-5-2` / `fable`, `claude-haiku-5-5` / `haiku`)
- `OPENAI_API_KEY` (`openai`, default `gpt-6.1-sol` / `sol`; also `gpt-6-astra` / `astra`, `gpt-6.1-terra` / `terra`, `gpt-6-luna` / `luna`)
- `GROQ_API_KEY` (`groq`, default `openai/gpt-oss-120b`; also `openai/gpt-oss-20b`, `qwen/qwen3-32b`, `meta-llama/llama-4-maverick-17b-128e-instruct`, `llama-3.3-70b-versatile`)
- `OLLAMA_BASE_URL` (`ollama`, default `qwen3-coder:latest`)
- No key / `--mock`: deterministic offline mock synthesizer for all demos

## Demos Included

- `/` (`index.html`): Dashboard linking all Spec and Zero-Spec Proxy counterparts + live Activity HUD + model switcher + source inspector
- `/heart-rate.html` & `/heart-rate-proxy.html`: BLE GATT Heart Rate Monitor (`navigator.heartRate` WebIDL vs. zero-spec `window.api.heartRate` Proxy, plus `/heart-rate-prose.html`)
- `/haptics.html` & `/haptics-proxy.html`: macOS Force Touch Taptic Engine (`navigator.haptics` WebIDL vs. zero-spec `window.api.haptics` Proxy)
- `/thermal.html` & `/thermal-proxy.html`: macOS Thermal Pressure & Battery Telemetry (`navigator.thermal` WebIDL vs. zero-spec `window.api.thermal` Proxy)
- `/ambient-light.html` & `/ambient-light-proxy.html`: Host-quantized Ambient Light (SRI-pinned `<link rel="capability-spec" integrity="sha384-...">` vs. zero-spec `window.api.ambientLight` Proxy)
- `/compute-pressure.html`: W3C Compute Pressure Level 1 (`window.PressureObserver`) via lazy `<link rel="spec">` + `new Proxy()` trap materialization
- `/window-api.html`: Free-form zero-spec discovery playground over recursive `window.api.*` `new Proxy()`, multi-transport planning, capability refusal, and spec export
- `/compare-formats.html`: Side-by-side latency, SRI provenance, and assertion verification comparison over `/api/provenance`
