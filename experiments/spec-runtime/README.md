# Spec Runtime Experiment (Interceptium/CDP + Narrow Hardware Transports)

A local, runnable prototype implementing [06-runtime-capability-synthesis.md](../../docs/dev-trials/06-runtime-capability-synthesis.md) and [browserless.md](../../content/posts/browserless.md).

Pages declare missing capabilities using inert `<script type="text/spec">` blocks, SRI-pinned `<link rel="capability-spec" integrity="sha384-...">`, lazy `<link rel="spec" data-mount="window.PressureObserver">`, or zero-declaration calls to `window.api.*`. An Interceptium-style CDP proxy (`Fetch.enable` response hook + `Runtime.addBinding` + `Runtime.evaluate`) either synthesizes specs up front or mounts lightweight JavaScript `Proxy` shells that materialize and `node:vm`-verify bindings only when invoked.

## Quickstart

```bash
cd experiments/spec-runtime
npm install
npm run build-helpers
npm test

# Launch all demos interactively in Chrome with offline deterministic synthesis
npm run start:mock

# Or auto-consent host transports for rapid exploration
node src/cli.js --mock --auto-consent --demo=compute-pressure
node src/cli.js --mock --auto-consent --demo=window-api
node src/cli.js --mock --auto-consent --demo=heart-rate

# Allow fetching external W3C/WHATWG specs over HTTPS in <link rel="spec">
GEMINI_API_KEY=... node src/cli.js --allow-remote-specs --demo=compute-pressure
GROQ_API_KEY=...   node src/cli.js --demo=window-api
```

## Supported Providers

Set `--provider=<name>` (or `SPEC_LLM_PROVIDER`) or export one of:
- `GEMINI_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` (`google`, default `gemini-2.5-flash`)
- `GROQ_API_KEY` (`groq`, default `llama-3.3-70b-versatile`)
- `ANTHROPIC_API_KEY` (`anthropic`, default `claude-sonnet-4-20250514`)
- `OPENAI_API_KEY` (`openai`, default `gpt-4.1-mini`)
- `OLLAMA_BASE_URL` (`ollama`, default `qwen2.5-coder:14b`)
- No key / `--mock`: deterministic offline mock synthesizer for all demos

## Demos Included

- `/` (`index.html`): Dashboard linking all 4 hardware demos + format comparison
- `/heart-rate.html`: BLE GATT Heart Rate Monitor (`navigator.heartRate`, CoreBluetooth + raw `0x2A37` binary simulator, WebIDL + assertions)
- `/heart-rate-prose.html`: Same heart-rate capability declared via pure prose (`data-format="prose"`)
- `/haptics.html`: macOS Force Touch Taptic Engine (`navigator.haptics`, `userActivation` + 20 Hz cooldown)
- `/thermal.html`: macOS Thermal Pressure & Battery Telemetry (`navigator.thermal`, adaptive canvas workload)
- `/ambient-light.html`: Host-quantized Ambient Light (`navigator.ambientLight`, loaded via `<link rel="capability-spec" integrity="sha384-...">`)
- `/compute-pressure.html`: W3C Compute Pressure Level 1 (`window.PressureObserver`) via lazy `<link rel="spec">` + `new Proxy()` trap materialization
- `/window-api.html`: Zero-spec dynamic discovery playground over recursive `window.api.*` `new Proxy()`, multi-transport planning, capability refusal, and spec export
- `/compare-formats.html`: Side-by-side latency, SRI provenance, and assertion verification comparison over `/api/provenance`
