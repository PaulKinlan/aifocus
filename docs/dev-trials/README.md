# Dev Trials & Experimental Browser Engineering Plans

Detailed engineering architecture and test plans exploring how experimental browser features, renderer prototypes, native OS escape hatches, and 100-app validation harnesses can be built and evaluated before merging code into Chromium.

These plans capture and extend ideas from Paul and Amit's discussion alongside the essays and harnesses in this repository. They live outside Hugo's `content/` tree (`docs/dev-trials/`) so engineering specs, schemas, and threat models stay versioned in git without publishing as blog pages.

## Plan Documents

| Document | Scope | Key Question Answered |
|---|---|---|
| [01-proxy-and-cdp-harness.md](./01-proxy-and-cdp-harness.md) | Evolving Fauxmium and Interceptium into a unified `devtrial` harness over Chrome for Testing and CDP | What can a proxy + `document_start` WebIDL shim test faithfully in a real Chrome binary, and where does fidelity break? |
| [02-changing-the-renderer.md](./02-changing-the-renderer.md) | Five-tier renderer experimentation ladder (Paint Worklets/Shadow DOM, HTML-in-Canvas subtrees, Wasm shadow renderers, Servo/Ladybird sidecars, Canary modular engine seam) | How can teams prototype layout, paint, and compositor ideas without paying Chromium rebuild costs on every idea? |
| [03-native-escape-hatch.md](./03-native-escape-hatch.md) | Voicebox's typed `EnvironmentDescriptor` model (`browser` / `fence` / `server`), `sandbox-probe/1`, `voicebox-transport/1`, loopback auth, and proposed Web Environment API (`navigator.environments`) | How should an Environment API delegate across in-browser sandboxes, fenced client tools, and paired servers without exposing ambient OS or loopback privileges? |
| [04-test-matrix-and-labs-plan.md](./04-test-matrix-and-labs-plan.md) | Empirical audits (`T_code` vs `T_process`), 60-app adversarial pilot, live `browser-environment-broker` + 5 planned `/labs/`, and `/agents.md` trial bundles | How do we measure real Dev Trial friction next week and separate genuine signal from synthetic AI demo noise? |
| [05-llm-spec-prototyping-targets.md](./05-llm-spec-prototyping-targets.md) | Engine hackability matrix (Ladybird `LibWeb`, Chromium + CDP/BiDi, Firefox Nightly Experiments/Artifact Builds, Servo) and two-tier spec compiler routing | Which browser engine or runtime harness gives the lowest iteration latency and highest spec-synthesis accuracy per proposal type? |
| [06-runtime-capability-synthesis.md](./06-runtime-capability-synthesis.md) | Runtime capability synthesis over Interceptium/CDP, `<script type="text/spec">` vs. SRI-pinned `<link rel="capability-spec">`, two-half security boundary, and 4 hardware demos | How can a browser synthesize hardware-backed WebIDL APIs on the fly from page specs safely without trusting page prose on the host? |

## Quick Routing by Feature Archetype

| What We Want to Prototype | Minimum Viable Mechanism | Where Fidelity Breaks | Primary Plan Doc |
|---|---|---|---|
| New HTTP header, negotiation, or content policy | Interceptium CDP `Fetch` proxy + Edge Worker header injection | Speculative prefetch, early hints, or OS socket timing | [01-proxy-and-cdp-harness.md](./01-proxy-and-cdp-harness.md) |
| New DOM attribute or JS/WebIDL `navigator.*` surface | `Page.addScriptToEvaluateOnNewDocument` shim + WPT contract prober | Cross-origin frame boundaries or Blink C++ microtask timing | [01-proxy-and-cdp-harness.md](./01-proxy-and-cdp-harness.md) |
| Privileged OS/hardware APIs or browser chrome without C++ WebIDL | Firefox Nightly WebExtensions Experiments (`extensions.experiments.enabled`) or Artifact Builds (`./mach build faster`) | Adding brand-new `.webidl` bindings triggers a C++ compile; Chromium parity still needs a sidecar | [05-llm-spec-prototyping-targets.md](./05-llm-spec-prototyping-targets.md) |
| Custom CSS painting or single-box visual effect | Tier 1: `CSS.paintWorklet` + `CSS.registerProperty` + `ElementInternals` | Cannot resize sibling flow boxes or sample live cross-DOM textures | [02-changing-the-renderer.md](./02-changing-the-renderer.md) |
| Programmable rendering, transforms, shaders, or custom compositing over live DOM | Tier 2: HTML-in-Canvas (`<canvas content="drawable" layoutsubtree>`, `drawElementImage`, `texElementSubImage2D`, `drawElementImageToTexture`) | Outer canvas remains a replaced element; does not invent new Blink CSS layout keywords inside one `drawable` box | [02-changing-the-renderer.md](./02-changing-the-renderer.md) |
| Experimental CSS layout or box flow inside a subtree | Tier 3: Intercepted Wasm layout/paint (`OffscreenCanvas`) + synced ARIA mirror | Font metric parity, IME/text selection, and 60fps scroll latency | [02-changing-the-renderer.md](./02-changing-the-renderer.md) |
| Deep engine change (parser state, CSS cascade, stacking context, SVG/DOM compositing) | Tier 4: Warm `ccache`/`sccache` Ladybird (`LibWeb`/`LibJS`) or Servo fork inside `L1.5` `fence`, or streamed sidecar frame in Chrome | Long-tail real-site compatibility outside isolated test pages | [02-changing-the-renderer.md](./02-changing-the-renderer.md), [05-llm-spec-prototyping-targets.md](./05-llm-spec-prototyping-targets.md) |
| Hardware, local files, fenced compilers, or ACP agents | CDP pipe sidecar (`Runtime.addBinding` + `MessagePort`) or `navigator.environments` broker | Requires user picker UX, `sandbox-probe/1`, and `voicebox-transport/1` bundle checks | [03-native-escape-hatch.md](./03-native-escape-hatch.md) |

## Repository Context

- Live Environment API broker lab: [../../content/labs/delegated-authority/browser-environment-broker.md](../../content/labs/delegated-authority/browser-environment-broker.md) (`/labs/delegated-authority/browser-environment-broker/`)
- Runnable Interceptium/CDP runtime capability synthesis prototype: [../../experiments/spec-runtime/README.md](../../experiments/spec-runtime/README.md)
- Near-term `Spec -> WPT` vs. runtime-generated browser thesis: [../../content/posts/browserless.md](../../content/posts/browserless.md) (`/how-might-a-browser-be-developed/`)
- Companion draft capturing the Dev Trials inversion thesis: [../../content/posts/accelerating-dev-trials.md](../../content/posts/accelerating-dev-trials.md) (`draft: true`)
- Standalone Environment API draft essay: [../../content/posts/environments-web-escape-hatch.md](../../content/posts/environments-web-escape-hatch.md) (`draft: true`)
- Chrome for Testing + CDP proxy precedents: [../../content/posts/intereception.md](../../content/posts/intereception.md) (`/interception/`)
- Voicebox environments, `sandbox-probe/1`, and ACP delegation notes: [../../content/posts/voice.md](../../content/posts/voice.md) (`/voice-harness/`)
- Modular core vs. merge-queue bottleneck notes: [../../content/posts/merging.md](../../content/posts/merging.md) (`draft: true`)
- Existing Track 8 observability and polyfill labs: [../../content/labs/platform-observability/_index.md](../../content/labs/platform-observability/_index.md)
