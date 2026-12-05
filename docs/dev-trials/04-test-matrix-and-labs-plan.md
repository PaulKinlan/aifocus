# 04. Empirical Test Matrix, `/labs/` Prototypes & Agent Trial Contracts

This plan turns the discussion with Amit into concrete measurements you can run next week, five runnable `/labs/` prototypes that extend Track 8 (`platform-observability`), and a machine-readable contract format so fast-moving Dev Trials remain usable by language models despite training cutoffs.

---

## Part A: Four Real-World Empirical Tests (Next-Week Execution Plan)

### 1. End-to-End Friction Stopwatch (Single Real Feature Audit)
Pick one concrete, self-contained feature request from WICG or Chromium issue triage and log wall-clock time + blocking events across four buckets:

| Bucket | What Is Measured | Concrete Artifacts Logged |
|---|---|---|
| `T_code` | AI-assisted C++/IDL implementation behind a Blink `RuntimeEnabledFeatures` flag (`status: "experimental"`) + unit tests | Prompt session duration, manual fixups, LOC touched, shared header conflicts |
| `T_build` | Chromium checkout sync, GN args, incremental Blink compile/link, trybot + CQ cycles | Clean vs. incremental build minutes, flake reruns |
| `T_process` | `Intent to Prototype`, ChromeStatus fields, OWNERS reviews, binary-size / security / privacy sign-offs | Review wait days, comments requiring design rewrites |
| `T_feedback` | Steps for an external developer to enable the flag, build a small reproducer, and file a crisp bug report | Onboarding clicks, bug signal quality |

**Decision threshold:** If `T_code` takes hours while `T_build + T_process + T_feedback` takes weeks, accelerating Chromium Dev Trials requires modular loading (`Plan 01` / `Plan 02`) and low-friction external testing before asking engineers to write more C++.

### 2. Structured 60-App Adversarial Stress Pilot
Take one active Dev Trial (such as `HTML-in-Canvas` or `WebMCP`) and generate 60 distinct test web apps split evenly (`15` per bucket) into forced stress classes instead of open-ended showcases:

1. **A11y, RTL, Zoom & Responsive (15 apps):** High-contrast `forced-colors`, `200%` text zoom, keyboard-only Tab/Escape navigation, right-to-left (`dir="rtl"`), `360px` mobile viewports, screen-reader accessible names.
2. **Cross-Origin, CSP & Taint Abuse (15 apps):** Nested opaque `<iframe>` sandboxes, strict `default-src 'none'` / `Connection-Allowlist`, tainted canvas/media reads, re-entrant `postMessage` races.
3. **Low-End Perf & Lifecycle Leaks (15 apps):** Rapid 500× mount/unmount loops, detached DOM retention checks, `AbortController` teardown under slow network/memory pressure, `PerformanceObserver` LoAF (`> 50ms`) tracking.
4. **Platform Composition (15 apps):** Nesting inside Shadow DOM (`delegatesFocus`), top-layer `<dialog>` / `popover="auto"`, CSS View Transitions, Invoker Commands (`commandfor`), and native `<form>` `FormData` submission.

**Primary metric:** Genuine Chromium bugs or concrete spec-clarification issues surfaced per 10 generated apps. Compare against open-ended "build 60 cool demos" baselines to measure signal density.

### 3. Pre-Chromium Bridge-vs-Blink Fidelity Audit
Implement one candidate proposal inside `devtrial` (Proxy + CDP shim in `Plan 01`, plus sidecar OS bridge from `Plan 03` if needed) before writing any Blink code. Ask 5 web developers and 2 coding agents to build small apps over 5 days and log every requested change to method names, defaults, options bags, error types, and event ordering.

**Primary metric:** Percentage of total API shape revisions discovered *before* touching Chromium C++.

### 4. Code-First vs. Explainer-First Critique A/B Test
Split a small peer reviewer pool (4 to 8 engine/web engineers) across two conditions on the same unshipped proposal:
- **Group A (Explainer First):** Reads the markdown explainer and sketches critiques before running code.
- **Group B (Prototype First):** Runs the live `devtrial` prototype + generated WebIDL/Boundary Report (`code-to-spec-inverter`) before reading prose rationale.

**Primary metric:** Count unique categories of issues raised per group (ergonomic friction vs. security/privacy threat model vs. long-term compatibility) to test where code-first accelerates clarity and where written rationale remains irreplaceable.

---

## Part B: Six `/labs/` Prototype Specifications (One Live, Five Planned)

`browser-environment-broker` is now live in Track 4 (`../../content/labs/delegated-authority/browser-environment-broker.md`, `/labs/delegated-authority/browser-environment-broker/`). The remaining five labs extend Track 8 (`../../content/labs/platform-observability/_index.md`) or anchor a new Track 11 (`browser-evolution`). Each reuses the existing Worker/browser testing conventions in Track 4 and Track 8 without duplicating `spec-polyfill-browser` (`Native vs. Polyfill` check) or `evidence-distiller-eval-harness` (`<= 4 KB` fault distillation).

| Lab Slug | Target Track | Core Primitives | Hypothesis (`claim`) | `confirm_signal` | `falsify_signal` | Reuse / Clean Boundaries |
|---|---|---|---|---|---|---|
| `browser-environment-broker` *(Live)* | Track 4 | Dedicated Worker + `MessageChannel` port transfer, `SubtleCrypto` (`ECDSA` identity keys + SHA-256 bundles), `sandbox-probe/1`, `PLACEMENT_BOUNDS`, `voicebox-transport/1` | Treating browser Workers, local fences (`L1.5`), native host tools, and paired servers as user-brokered environments sharing one attenuated `MessagePort` and audited bundle contract removes ad-hoc `localhost` daemons while enforcing observed boundaries. | Transfers real `MessagePort` into Dedicated Worker (`/js/browser-env-worker.js`), runs `sandbox-probe/1`, blocks `unbounded-executor` ceilings, and verifies `voicebox-transport/1` SHA-256 bundles. | Dropping fence isolation (`not-earned`) or swapping host key (`environment-key-mismatch`) blocks `minBoundary: "L1"` admission, while `.bashrc` (`dotfile-refused`), `../../etc/passwd` (`outside-root`), tampered digests, and post-revoke calls (`NotAllowedError`) fail closed. | Extends Voicebox `core/environment.ts` and `core/env-transport.ts` into a client-side `navigator.environments` reference broker. |
| `dev-trial-bridge` | Track 8 or Track 11 | Service Worker `FetchEvent`, `CustomElementRegistry`, `MessageChannel`, `PerformanceObserver`, `<link rel="prefetch">` | Most DOM, header, and local host proposals can be validated ergonomically via proxy/SW/bridge harnesses, separating bridgeable features from true engine-required hooks. | All 4 probe tiers execute deterministically with measured IPC overhead (`PerformanceObserver`) and assign clear Bridgeable vs. Engine-Required ratings. | Paint isolation, 60fps sibling reflow, and declarative prefetch probes fail under JS wrappers, pinning the exact lower bound where native C++/Rust hooks begin. | Reuses `<link rel="prefetch">` boundary logic conceptually from `spec-polyfill-browser`, focusing on **architecture routing across 4 escalation tiers** rather than spec-assertion counts. |
| `dev-trial-stress-swarm` | Track 8 | Sandboxed `<iframe>` pool, `PerformanceObserver` (`long-animation-frame`), `WeakRef` leak probe, `getBoundingClientRect()`, Accessibility Tree diff | Pairing high-volume generated test apps with bounded `<= 4 KB` telemetry distillation turns visual demo generation into an automated `Proposal A` vs `Proposal B` spec comparator. | Runs both candidate API shapes across the 4 adversarial buckets, exporting an aggregated **Spec Friction Diff** (boilerplate LOC, leak count, a11y gaps, p95 frame drops). | Toggle "Unseeded Happy-Path Mode" generates high demo pass scores while missing deliberate leak, a11y, and abort-race defects planted in the harness. | Mounts the distilled packet schema from `evidence-distiller-eval-harness` across *multi-app comparative sweeps* of two competing API proposals. |
| `dev-trial-discovery-store` | Track 11 | In-memory 1,000-trial registry (`RuntimeEnabledFeatures` + `devtrial.json` schema), subsystem collision graph, origin-scope toggle | Flat global flags fail at `N = 1,000`; problem-intent lookup, per-origin trial activation, and anti-gaming graduation scoring restore usability. | Intent search narrows `1,000` seeded entries to `< 5` matching trials, models pairwise `k(k-1)/2` collision surfaces cleanly, and ranks authentic site bug reports above synthetic hype. | Flipping to "Naive Popularity + Global Flags" triggers simulated subsystem conflict warnings and promotes spammy synthetic "+1" demos over high-bug-signal candidates. | Pairs directly with interactive visualizations proposed for `../../content/posts/accelerating-dev-trials.md`. |
| `code-to-spec-inverter` | Track 8 | Runtime `Reflect`/property descriptor introspection, WebIDL coercions (`valueOf`, `AbortSignal`), Blob downloads | Probing a live un-specced prototype extracts concrete WebIDL contracts, edge-case ambiguity reports, and `testharness.js` WPT tests in seconds rather than abstract debates. | Live introspection outputs valid WebIDL, catches planted `undefined`/`NaN`/aborted-signal inconsistencies, and exports runnable WPT diffs across v1 and v2 shims. | Shows an explicit **Uninferable Boundary List** proving threat models, privacy budgets, GC non-observability, and compat promises cannot be derived from runtime probing alone. | Complements `spec-polyfill-browser`: `spec-polyfill-browser` tests compliance against an *existing* draft; `code-to-spec-inverter` *synthesizes* starter WebIDL/WPT from raw prototype code. |
| `modular-trial-core` | Track 11 | Dedicated Worker / `.wasm` plugin modules, declared hook manifest (`dom.attr`, `fetch.header`, `paint`), fuel limit watchdog | Loading Dev Trials dynamically through a narrow, expiring capability seam eliminates `0 -> N` baseline binary bloat and isolates misbehaving trials from the core runtime. | Base core runs at `0 B` module overhead when trials are idle, enforces declarative hook permissions, traps runaway trials via fuel caps, and refuses expired `expiresAt` packs. | An undeclared cross-origin hook or post-expiry module is blocked deterministically, while an intentionally slow 16ms paint loop shows where isolated IPC breaks frame budgets. | Extends containment/plugin architecture from `malleable-worker-shell` and `browser-ephemeral-vm` to the *browser engine seam* scale discussed in `merging.md`. |

---

## Part C: Single-URL Machine-Readable Dev Trial Bundle (Closing the Model Gap)

As documented in `../../content/labs/platform-observability/model-gap-live-harness.md` (`/please-mind-the-model-gap/`), static model training weights lag recently shipped features by months or years. At 1,000 Dev Trials, **zero** models will have prior weights for a trial published this week.

Every Dev Trial manifest (`Plan 01`) should co-locate one predictable `/agents.md` (plus machine-readable artifacts under the same origin path) so developers can hand one URL to any coding agent before generating stress apps:

```text
https://trials.example.test/<trial-id>/
  devtrial.json          # Origin scope, expiresAt TTL, shims/proxy hooks
  agents.md              # Concise usage guardrails, anti-patterns, failure checks
  contract.webidl        # Exact interface signatures (human or code-to-spec inferred)
  tests/baseline.wpt.html
  examples/minimal.html
```

### Required Sections Inside Trial `agents.md`
1. **Availability & Cutoff Status:** Explicitly notes the feature is behind `--enable-experimental-web-platform-features` or `devtrial.json` (`expiresAt` date) and warns models not to assume it exists in Stable browsers without feature detection.
2. **Removed Draft Shapes / Anti-Patterns:** Lists renamed methods or deprecated properties from earlier iterations (the exact mechanism `model-gap-live-harness` checks against) so coding agents avoid hallucinating stale syntax.
3. **Minimal Runnable Example:** One copy-pasteable HTML/JS snippet with `AbortSignal`, cleanup on disconnect, and graceful fallback.
4. **Adversarial Checklist:** The exact 4 buckets (A11y/Zoom, CSP/Cross-Origin, Perf/Teardown, Composition) the trial author wants every generated test app to exercise before reporting feedback.
