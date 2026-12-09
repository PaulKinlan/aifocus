# Standalone Deployable Web Apps (5 × 5 Synthesis Matrix)

This directory holds five independent static web applications implemented across all **5 synthesis mechanisms** (**5 × 5 = 25 standalone demo pages** plus canonical defaults at `/<app>/` and the matrix portal at `/`).

Every file under `standalone-apps/` is completely decoupled from the workbench UI (`demos/`):
- Zero dependencies on workbench scripts, shared workbench stylesheets, or workbench backend routes.
- In a standard browser without CDP interception, each variant degrades cleanly and renders a baseline fallback notice showing the exact CLI command to attach Spec Runtime.
- Under Spec Runtime Chrome (`node src/cli.js --target-url=...`), CDP Response-stage interception inspects each page (or dynamically traps `window.api` / lazy `Proxy` globals), fetches same-origin `./specs/*` files where linked, verifies SRI digests, validates generated JS in `node:vm`, updates strict CSP headers if present, and injects the working runtime capability.

## Applications × Synthesis Methods Matrix (25 Pages)

| App | Default (`/`) | 1. Inline WebIDL | 2. Inline Prose | 3. External SRI `<link>` | 4. Lazy `<link rel="spec">` | 5. Zero-Spec `window.api.*` |
| --- | --- | --- | --- | --- | --- | --- |
| **Pulse Cadence** (`heartRate`, `haptics`, `thermal`) | `/pulse-cadence/` (`webidl`) | `/pulse-cadence/webidl.html` | `/pulse-cadence/prose.html` | `/pulse-cadence/sri-link.html` | `/pulse-cadence/lazy-spec.html` | `/pulse-cadence/window-api.html` |
| **Quiet Breath** (`haptics`, `heartRate`) | `/quiet-breath/` (`prose`) | `/quiet-breath/webidl.html` | `/quiet-breath/prose.html` | `/quiet-breath/sri-link.html` | `/quiet-breath/lazy-spec.html` | `/quiet-breath/window-api.html` |
| **Lumen Folio** (`ambientLight`) | `/lumen-folio/` (`sri-link`) | `/lumen-folio/webidl.html` | `/lumen-folio/prose.html` | `/lumen-folio/sri-link.html` | `/lumen-folio/lazy-spec.html` | `/lumen-folio/window-api.html` |
| **Frame Governor** (`PressureObserver` / `computePressure`) | `/frame-governor/` (`lazy-spec`) | `/frame-governor/webidl.html` | `/frame-governor/prose.html` | `/frame-governor/sri-link.html` | `/frame-governor/lazy-spec.html` | `/frame-governor/window-api.html` |
| **Studio Deck** (`accelerator`, `thermal`, `presence`, `localVision`, `desktopShell`, `fileWorkspace`) | `/studio-deck/` (`window-api`) | `/studio-deck/webidl.html` | `/studio-deck/prose.html` | `/studio-deck/sri-link.html` | `/studio-deck/lazy-spec.html` | `/studio-deck/window-api.html` |

## Quick Launch (Chrome for Testing + Workbench Side-by-Side)

From `experiments/spec-runtime`:

```bash
# Public Workers demos (Tab 1) + local Workbench Live Stream on :4174 (Tab 2)
npm run demo

# Offline deterministic mock fallback against public Workers demos + Workbench
npm run demo:mock

# Local static origin (:4173, run npm run serve:standalone first) + Workbench (:4174)
npm run demo:local

# Local Workbench with Live Stream open on port 4174
npm run demo:workbench
```

## Serve Locally on a Separate Origin

Start the plain static HTTP server (defaults to `http://127.0.0.1:4173`, serving static assets only):

```bash
cd experiments/spec-runtime
npm run serve:standalone
```

In a second terminal, launch Spec Runtime Chrome pointed at that standalone origin:

```bash
cd experiments/spec-runtime
node src/cli.js --mock --auto-grant --allow-host-synthesis \
  --target-url=http://127.0.0.1:4173/ \
  --allow-origin=http://127.0.0.1:4173
```

To use a live LLM instead of `--mock`:

```bash
GEMINI_API_KEY=... node src/cli.js --auto-grant --allow-host-synthesis \
  --target-url=http://127.0.0.1:4173/ \
  --allow-origin=http://127.0.0.1:4173
```

## Public Cloudflare Workers Deployment

This directory is configured via `../wrangler.standalone.jsonc` as a static-assets Cloudflare Worker at:

- `https://spec-runtime-standalone.kinlan-test.workers.dev/`

Attach local Spec Runtime Chrome + local hardware transports directly to the live HTTPS origin:

```bash
cd experiments/spec-runtime
node src/cli.js --auto-grant --allow-host-synthesis \
  --target-url=https://spec-runtime-standalone.kinlan-test.workers.dev/ \
  --allow-origin=https://spec-runtime-standalone.kinlan-test.workers.dev
```

Re-deploy or run automated public HTTPS E2E checks from `experiments/spec-runtime`:

```bash
npm run deploy:standalone
node src/verify-public-e2e.js --url=https://spec-runtime-standalone.kinlan-test.workers.dev
```

Notes for HTTPS origins:
- `sri-link.html` and `lazy-spec.html` variants fetch `./specs/*` from their own origin, which `fetchSpecForCdp` permits automatically when the page origin is in `--target-url` or `--allow-origin`.
- If a third-party page links to spec files on a separate HTTPS host outside `w3c.github.io`, `wicg.github.io`, `whatwg.org`, or `tc39.es`, pass `--allow-remote-specs`.
- `sanitizeInterceptedResponseHeaders` strips CDN `content-encoding`, `content-length`, `transfer-encoding`, and `etag` headers when fulfilling intercepted HTML responses with synthesized shims.
