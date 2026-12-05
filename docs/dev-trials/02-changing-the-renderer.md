# 02. Prototyping Changes to the Renderer

Proxies and JavaScript shims validate API contracts and HTTP headers well, yet fail as soon as a proposal changes CSS layout resolution, paints live HTML inside custom graphics surfaces, or alters the compositor. Recompiling full Chromium for every hypothesis bottlenecks iteration even when language models generate the C++ diff quickly.

This plan outlines a five-tier escalation ladder so a feature starts at the cheapest layer that still captures the signal needed, climbing only when fidelity limits block validation.

```mermaid
flowchart TD
  Start["Proposed Renderer Feature"] --> Q1{"Changes sibling flow or needs pixel/shader control over live DOM?"}
  Q1 -->|"No (single box paint, custom attr, overlay)"| T1["Tier 1: In-Blink Surface Hooks"]
  Q1 -->|"Yes"| Q2{"Can the experiment live inside a canvas subtree while keeping Blink layout & a11y?"}
  Q2 -->|"Yes (transforms, shaders, hit-test, custom subtree compositing)"| T2["Tier 2: HTML-in-Canvas Programmable Subtree"]
  Q2 -->|"No (new internal CSS layout or cascade rules)"| Q3{"Can an isolated Wasm subtree prove layout UX?"}
  Q3 -->|"Yes, tolerant of font or IME deltas"| T3["Tier 3: Wasm Shadow-Renderer Proxy"]
  Q3 -->|"Needs native cascade, compositing, or C++/Rust speed"| Q4{"Ready to validate C++ or Rust architecture outside Blink?"}
  Q4 -->|"Yes"| T4["Tier 4: Small-Engine Sandbox (Servo, Ladybird, Blitz)"]
  Q4 -->|"Validated demand targeting Chrome Canary"| T5["Tier 5: Modular Blink Dev Trial Seam (or CL)"]
```

## Tier 1: In-Blink Surface Hooks (Zero Engine Compile)

Use existing Chromium extensibility hooks inside `devtrial` (Plan 01) whenever visual experiments do not need to alter sibling CSS layout flow or extract live cross-origin pixels.

### Mechanisms
- `CSS.paintWorklet` + `CSS.registerProperty()` + CSS Typed OM (plus flag-gated CSS Layout Worklets) for custom CSS backgrounds, borders, paint effects, and experimental layout callbacks driven synchronously by typed CSS custom properties.
- Custom Elements + Shadow DOM + `ElementInternals` for new semantic tags, form participation, ARIA role exposure, and slot composition.
- WebGL2 / WebGPU canvas overlays linked via `ResizeObserver` and `IntersectionObserver`.

### Fidelity & Hard Limits
- Fast iteration (seconds) in stock Chrome for Testing with authentic Accessibility Tree semantics via `ElementInternals`.
- Hard limits: Paint Worklets cannot read DOM text directly, resize outer box geometry cleanly for siblings, or sample rendered HTML elements into GPU textures. Sampling live rendered elements into 2D, WebGL2, or WebGPU textures while preserving DOM interaction belongs to Tier 2 (`HTML-in-Canvas`).

## Tier 2: HTML-in-Canvas Programmable Subtree Renderer (Zero Engine Compile)

When an experiment needs pixel-level rendering control, custom spatial positioning, custom compositing, or shader effects over live HTML without losing Blink's typography, form controls, input handling, or accessibility tree, [WICG HTML-in-Canvas](https://github.com/WICG/html-in-canvas) bridges DOM layout with programmable 2D/WebGL2/WebGPU drawing inside a `<canvas>` subtree (enabled by default in Chrome 157+, or via Origin Trial / `chrome://flags/#canvas-draw-element` on Chrome 148–156, and stress-tested across dozens of demos at [html-in-canvas.page](https://html-in-canvas.page/)).

### Mechanisms
- **Drawable Canvas Subtrees & Transparent Slot Adoption:** Declare `<canvas content="drawable" layoutsubtree>` around `drawable` child elements—or wrap arbitrary existing light DOM in place inside a Shadow DOM host (`<div drawable><slot></slot></div>`, the pattern used by `SurfaceElement.adopt(el)` in [html-in-canvas.page](https://html-in-canvas.page/))—so Interceptium (Plan 01) can upgrade target page sections without rewriting application semantics.
- **Paint Synchronization & Backing Sizing:** `canvas.onpaint` fires whenever any drawable descendant's rendering changes, and `canvas.getElementImageDefaultSize(el)` exposes the backing texture pixel dimensions needed for crisp scaling across device pixel ratios.
- **2D, WebGL2, and WebGPU Surface Pipelines:**
  - **Canvas 2D:** `ctx.drawElementImage(el, x, y, w, h)` paints live HTML through arbitrary transforms, clips, shadows, and filters while keeping hit-testing aligned automatically.
  - **WebGL2:** `gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, el)` uploads live DOM straight into GPU textures for GLSL fragment/vertex distortion.
  - **WebGPU:** `device.queue.drawElementImageToTexture({ source }, { texture })` (or `copyElementImageToTexture({ source }, { destination: { texture } })` on earlier Chromium revisions) streams DOM subtrees directly into WGSL compute/render passes.
- **Synchronized Hit-Testing & Focus Geometry:** In 2D contexts `drawElementImage()` updates interaction bounds automatically; under WebGL2, WebGPU, or custom spatial projections, `canvas.updateElementGeometry(el, { canvasTransform: domMatrix })` keeps pointer hit-testing, hover states, focus rings, and assistive-technology bounding rects locked to where the element actually paints.

### Control Unlocked Inside the Element
Because Blink still lays out and exposes the live subtree while JavaScript/WGSL/GLSL controls painting, everything *inside* the `<canvas>` can be driven programmatically without recompiling the browser:
- Custom 2D/3D spatial layouts, physics-driven UI containers, portals (`<dom-portal>`), live multi-state view transitions (`<live-transition>`), and reversible DOM time-scrubbing (`<dom-rewind>`).
- Per-element GLSL/WGSL post-processing shaders (`fx="ripple|glass|crt|dissolve"`), split per-block text transformations (`TextTwin`), and mixed HTML + `<video>` frame capture into WebCodecs or WebRTC (`LiveSurface`).
- Full fidelity on everything JS/Wasm shadow renderers struggle to emulate: native CSS cascade on child markup, OS font fallback and shaping, IME composition popups, native text selection, embedded `<video>`, and semantic ARIA/form controls.

### Fidelity & Hard Limits
- **Outer Box Boundary:** The outer `<canvas>` still participates in surrounding page layout as a replaced element, so changing how *external* siblings flow around an arbitrary inline box still requires Tier 4 or Tier 5.
- **No New CSS Parser/Layout Engine Primitives:** HTML-in-Canvas does not let a feature invent new Blink CSS cascade keywords or alter inline/block flow *within* a single monolithic `drawable` box; finer per-token or per-item control requires marking multiple child elements as `drawable` or moving to Tier 3 (`Wasm Shadow-Renderer`).
- **Context Loss & Security Boundaries:** Production wrappers must degrade back to standard DOM layout (`showPlain()`) on WebGL/WebGPU context loss and operate strictly within Chromium's cross-origin tainting and pixel-readback restrictions.

## Tier 3: Shadow-Renderer Proxy (Wasm Layout & Paint Inside Chrome)

When a proposal requires experimental layout rules (such as new constraint layout modes, custom text-breaking algorithms, or non-Blink box geometry inside a subtree) that neither Blink nor HTML-in-Canvas subtrees express natively, Interceptium swaps the targeted markup subtree for a compiled WebAssembly renderer running inside `OffscreenCanvas` while mirroring semantics into a hidden accessibility DOM.

### Pipeline
1. CDP `Fetch` rewrites elements carrying an experimental attribute or tag (e.g., `<layout-constraint>` or `<custom-flow>`) to boot a Worker hosting a modular layout/paint engine in Wasm (for example Taffy/Yoga for box geometry, HarfBuzz for shaping, and CanvasKit/Skia or WebGPU for drawing).
2. Keyboard events, focus changes, and pointer coordinates intercept against a synchronized, visually hidden (never clipped via `display: none`) semantic DOM subtree (`aria-*`, `<button>`, `<input>`) so assistive technology, tab order, and form submission remain live during testing.
3. Frame timing logs main-thread overhead vs. Worker `OffscreenCanvas` draw cost via `PerformanceObserver` LoAF (`long-animation-frame`) entries.

### Divergence Risks to Measure Explicitly
- Font fallback and subpixel antialiasing differences between OS/Wasm shapers and Chrome's Skia font cache.
- Native OS IME composition popups, selection handles, and autofill anchoring on mirrored inputs.
- 1-frame scroll synchronization lag when composited scrolling in Blink outpaces JS-synchronized `OffscreenCanvas` transforms.
- Drift between painted hitboxes and mirrored ARIA bounding rects after dynamic resizing.

## Tier 4: Small-Engine Dev Trial Sandboxes (Servo, Ladybird, Blitz)

When layout cascade interaction, speculative parsing, compositing security boundaries, or DOM-to-GPU upload genuinely require native engine code, prototyping directly in Chromium incurs heavy link times and multi-million-line header churn. Smaller open engines let AI-assisted teams modify layout, style, and compositor pipelines with build cycles measured in seconds to minutes instead of hours.

### Two Usage Modes
- **Mode A (Local Conformance & Automated Stress Harness):** Boot a patched Servo, Ladybird, or Blitz build on a local test machine and run the automated stress suite + WPT runner against it. This validates real engine complexity, C++/Rust memory ownership, layout invalidation cycles, and multi-pass paint cost before writing a Blink Design Doc.
- **Mode B (Streamed Sidecar Subtree in Chrome):** Run the custom engine headlessly as a local sidecar controlled by Interceptium (Plan 01), mount the target region inside Chrome as a `MediaStream` / `VideoFrame` WebRTC or WebTransport texture, and forward pointer/keyboard events back to the sidecar. Web developers evaluate interactive demos directly inside their Chrome window while an experimental renderer draws the subtree.

### Using Voicebox `fence` Environments as the Sidecar Execution Substrate
Running experimental native C++/Rust renderers cleanly benefits from Voicebox's `L1.5` `fence` design ([03-native-escape-hatch.md](./03-native-escape-hatch.md)): transient `systemd-run --user` + `bwrap` isolation enforces `Seccomp: 2`, `CapEff: 0`, read-only system mounts (`EROFS`), auto-expiry via `RuntimeMaxSec`, and scrubbed child environments (`lib/fence-child-env.mjs`). Moving generated stress-app fixtures from Chrome `opfs` into the fenced renderer and pulling WPT/telemetry outputs back uses `voicebox-transport/1` verified bundles (`<= 100` files, `<= 4 MiB`, SHA-256 verified, dotfiles refused) instead of mounting shared host filesystem paths.

### Engine Selection Inside Tier 4 (Ladybird vs. Servo)
- **Ladybird (`LibWeb` / `LibJS`, `~5-20s` incremental build in a warm `ccache`/`sccache` container):** Primary automated C++ target when synthesizing parser states, cascade rules, or stacking-context invariants from spec text. Ladybird copies numbered WHATWG/W3C algorithm steps verbatim above C++/Rust blocks (with deviations flagged `// AD-HOC:`), names classes directly after spec nouns (`Navigable`, `HTMLParser`, `Transferable`), and sits at ~1/50th of Chromium's C++ LOC, pairing cleanly with `.idl` generation and headless WPT verification (see [05-llm-spec-prototyping-targets.md](./05-llm-spec-prototyping-targets.md)).
- **Servo (`~15-45s` incremental Rust build):** Strong modular crate isolation for parallel CSS layout, WebGPU, and crypto primitives, though Rust borrow-checker constraints across cyclic DOM graphs tend to require extra compile-retry iterations in automated agent loops.

### Limits & Exit Criteria
Small engines differ from Blink across niche web-compat quirks, extensions, and GPU driver workarounds. Tier 4 succeeds as an **architecture and ergonomics filter**, not as a web-compatibility oracle: once Mode A + 50 stress apps prove the design holds and clarify WebIDL + WPT invariants, a human Blink engineer (or spec-guided agent) ports only the winning ~0.1% design into Chromium cleanly.

## Tier 5: Modular Blink / Chromium Dev Trial Seam (Long-Term Experiment)

If Amit and Chrome teams eventually push past dozens of flags toward hundreds or thousands of concurrent Dev Trials, compiling every candidate feature into `third_party/blink/renderer/platform/runtime_enabled_features.json5` hits four hard walls:

1. **Header & Merge Contention:** Shared core types (`Document`, `Element`, `LayoutObject`, `ComputedStyle`) become merge bottlenecks when hundreds of experimental flags touch common hooks (mirroring the modular-core pattern discussed in `../../content/posts/merging.md`).
2. **Binary Size & Binary Audit Overhead:** Dead/experimental C++ shipped inside Stable/Beta builds inflates install size even when turned off by default.
3. **Combinatoric State-Space Explosion:** `N` compiled boolean flags create `2^N` internal feature-interaction states for ClusterFuzz and stability triage.
4. **Manual Flag Fatigue:** Unbounded growth turns `chrome://flags` and ChromeStatus maintenance into full-time triage overhead.

### Designing a Narrow Canary-Only Modular Seam
Rather than baking 1,000 prototypes permanently into `chrome.dll` / `Chrome.framework`, an experimental **Canary / Chrome-for-Testing-only** build (`--enable-dev-trial-pack=<manifest>`, explicitly disabled in Beta and Stable release configs) could test loading isolated feature packs through one fixed, strict boundary:

- **Interface Registry:** Packs register experimental WebIDL definitions dynamically into V8 per-origin contexts scoped strictly to opted-in test sites.
- **Isolated Execution:** Logic executes inside a sandboxed utility / renderer-side Wasm component or Mojo service rather than raw unsandboxed Blink heap pointers.
- **Attenuated Hook Surface:** Packs declare explicit hook requirements (`hook:css.property`, `hook:paint.layer`, `hook:fetch.filter`) enforced by the seam rather than holding arbitrary DOM mutation privileges across unrelated origins.
- **Mandatory 90-Day TTL:** Every loaded pack carries a compiled `expiresAt` stamp; expired packs stop booting automatically unless formally promoted into standard Chromium source with a ChromeStatus entry and Origin Trial review.

## Tier Selection Summary

| Tier | Iteration Time | Compiles Engine? | Real Cascade / GPU Texture? | Best Use Case |
|---|---|---|---|---|
| 1. In-Blink Surface Hooks | Seconds | No | Paint Worklet only | CSS painting, declarative HTML attributes, shadow UI |
| 2. HTML-in-Canvas Subtree | Seconds | No | Yes (real Blink layout/a11y + 2D/WebGL2/WebGPU textures) | Programmable rendering, shaders, transforms, and hit-tested compositing inside an element |
| 3. Wasm Shadow-Renderer | Minutes | Wasm only | Yes (inside Worker `OffscreenCanvas`) | Custom layout systems or non-Blink DOM flow rules inside an isolated subtree |
| 4. Small-Engine Sandbox | Minutes to Hours | Small C++/Rust engine | Yes (authentic layout & compositor) | High-confidence architecture stress testing before Blink CLs |
| 5. Modular Blink Seam | Hours to Days (Build once) | Chrome Canary seam | Yes (native Blink) | Evaluating high-volume Chrome Dev Trials with hard expiry dates |
