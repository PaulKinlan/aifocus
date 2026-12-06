# Standalone Deployable Web Apps

This directory holds five independent static web applications and a landing portal designed as external test targets for **Spec Runtime**.

Every file under `standalone-apps/` is completely decoupled from the workbench UI (`demos/`):
- Zero dependencies on workbench scripts, shared workbench stylesheets, or workbench backend routes.
- In a standard browser without CDP interception, each app degrades cleanly and renders a baseline fallback message showing the CLI command to attach Spec Runtime.
- Under Spec Runtime Chrome (`node src/cli.js --target-url=...`), CDP Response-stage interception inspects each page (or dynamically traps `window.api` / lazy `Proxy` globals), fetches same-origin `./specs/*` files where linked, verifies SRI digests, validates generated JS in `node:vm`, updates strict CSP headers if present, and injects the working runtime capability.

## Applications & Methods Covered

| App | Path | Synthesis Method | Spec / Surface |
| --- | --- | --- | --- |
| Portal | `/` | Overview & CLI helper | Probes capability availability across all 5 apps |
| **Pulse Cadence** | `/pulse-cadence/` | 1. Inline WebIDL (`<script type="text/spec" data-format="webidl">`) | `navigator.heartRate`, `navigator.haptics`, `navigator.thermal` |
| **Quiet Breath** | `/quiet-breath/` | 2. Inline Prose (`<script type="text/spec" data-format="prose">`) | `navigator.haptics`, `navigator.heartRate` |
| **Lumen Folio** | `/lumen-folio/` | 3. External SRI `<link rel="capability-spec" integrity="sha384-...">` | `navigator.ambientLight` (`./specs/ambient-light.spec`) |
| **Frame Governor** | `/frame-governor/` | 4. Lazy `<link rel="spec">` Proxy trigger | `window.PressureObserver` (`./specs/compute-pressure.spec.md`) |
| **Studio Deck** | `/studio-deck/` | 5. Zero-Spec `window.api.*` Proxy | Dynamic calls to `accelerator`, `thermal`, `presence`, `localVision`, `desktopShell`, `fileWorkspace` |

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

## Deploy Online (GitHub Pages / Cloudflare Pages / Netlify)

Publish the `experiments/spec-runtime/standalone-apps/` directory directly as static assets (no build step required), then attach Chrome via HTTPS origin allowlisting:

```bash
node src/cli.js --auto-grant --allow-host-synthesis \
  --target-url=https://your-deployed-site.example/ \
  --allow-origin=https://your-deployed-site.example
```

Notes for HTTPS origins:
- `lumen-folio` and `frame-governor` fetch `./specs/*` from their own origin, which `fetchSpecForCdp` permits automatically when the page origin is in `--target-url` or `--allow-origin`.
- If a third-party page links to spec files on a separate HTTPS host outside `w3c.github.io`, `wicg.github.io`, `whatwg.org`, or `tc39.es`, pass `--allow-remote-specs`.
