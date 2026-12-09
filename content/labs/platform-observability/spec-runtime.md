---
title: "spec runtime: cdp webidl & capability synthesis"
seotitle: "Spec Runtime — CDP WebIDL & Capability Synthesis Workbench"
description: "Interceptium/CDP capability workbench synthesizing runtime WebIDL and Proxy shims on demand across a 5 x 5 static Cloudflare Workers testbed and 18 narrow host transports."
date: 2026-12-09T14:55:00Z
weight: 35
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "8. Crawler Visibility, Model Cutoffs & Quality Evals"
why: "Testing new WebIDL interfaces (`<script type=\"text/spec\">`), integrity-pinned external specs, lazy `Proxy` APIs, and unannounced `window.api.*` desire paths against real web applications usually requires compiling a custom Chromium fork or asking every demo page to import workbench boilerplate."
enables: "Rapid iteration on proposed DOM, CSS, and hardware-backed Web APIs over stock Chrome for Testing using Chrome DevTools Protocol (`Fetch.enable`, `Runtime.addBinding`, `Runtime.evaluate`), while isolating untrusted synthesized renderer JS from pre-audited Node host transports."
how_it_works:
  - "Open the embedded **5 x 5 Standalone Matrix** portal below directly in a standard browser: every application renders in **Stock Browser Mode** (`inert` / graceful manual fallback) because static pages contain zero workbench scripts or API endpoints."
  - "Clone [`PaulKinlan/spec-runtime`](https://github.com/PaulKinlan/spec-runtime), install dependencies (`npm install && npm run build-helpers`), and run `npm run demo` to launch Chrome for Testing against the live Cloudflare Workers origin alongside the Workbench Live Stream (`http://127.0.0.1:4174/?inspector=stream`)."
  - "Open any cell in the 5 x 5 matrix (`Pulse Cadence`, `Quiet Breath`, `Lumen Folio`, `Frame Governor`, or `Studio Deck`) across all 5 mechanisms: Inline WebIDL, Inline Prose, External SRI `<link>`, Lazy `<link rel=\"spec\">`, and Zero-Spec `window.api.*` Proxy."
  - "Inspect the Workbench Stream and Code tabs as CDP intercepts HTML responses, patches strict `Content-Security-Policy` headers with `sha256` script hashes, verifies generated JS inside an isolated `node:vm` sandbox, and routes hardware calls (`ble-gatt`, `macos-haptics`, `macos-thermal`, `macos-ambient-light`, Metal, and NaturalLanguage) over audited transports."
  - "Switch to `/build.html`, `/idl-studio.html`, `/primitive-lab.html`, or `/spec-labs.html` in the Workbench tab to draft WebIDL specs, test HTML-in-Canvas and CSS Paint substrates, run the Security Boundary Audit, or crystallize observed `window.api.*` calls into engine scaffolds."
inspiration_posts:
  - title: "how might a browser be developed?"
    href: "/how-might-a-browser-be-developed/"
  - title: "intercepting the web with an llm"
    href: "/interception/"
  - title: "the browser is the sandbox"
    href: "/the-browser-is-the-sandbox/"
hypothesis:
  claim: "Pairing CDP response-stage HTML/CSP rewriting and isolated `node:vm` contract verification with 18 narrow, host-enforced hardware/OS transports allows a stock Chrome binary to materialize declarative WebIDL, SRI-pinned specs, lazy proxies, and zero-spec `window.api.*` surfaces on unmodified HTTPS origins."
  confirm_signal: "All 25 pages across the 5 x 5 decoupled Cloudflare Workers testbed degrade cleanly in stock browsers and pass automated eager (`39/39`), lazy (`13/13`), and dynamic `window.api.*` (`14/14`) verification with `node:vm` contract checks and `sha256` CSP header preservation."
  falsify_signal: "Renderer JavaScript shims over CDP still cannot emulate native Blink C++ microtask/speculative-prefetch hooks or browser-process-verified `userActivation`, and `--allow-host-synthesis` remains gated behind AST auditing, 3-OS `node:vm` dry-runs, and explicit human approval rather than running automatically on page load."
open_questions:
  - "Which `window.api.*` desire paths remain deterministic enough across model versions to pin into reproducible `web-platform-tests` artifacts without human WebIDL edits?"
  - "What browser-process IPC seam would verify transient `userActivation` and cross-origin iframe isolation natively without the overhead of per-API Chromium C++ plumbing?"
iterations:
  - date: "2026-12-05"
    summary: "Built initial Interceptium/CDP prototype with `<script type=\"text/spec\">`, SRI-pinned `<link rel=\"capability-spec\">`, lazy `window.PressureObserver` Proxy, and recursive `window.api.*` discovery over 4 macOS hardware transports."
  - date: "2026-12-06"
    summary: "Expanded to WebIDL API Studio (24 templates), 7 Spec Engineering Labs (fault replay, interop, boundary security fuzzer, engine graduation), Primitives & Canvas Lab (HTML-in-Canvas + CSS Paint), 18 host transports with 6 Swift helpers, and opt-in runtime host synthesis."
  - date: "2026-12-09"
    summary: "Built the standalone 5 x 5 static matrix (`spec-runtime-standalone.kinlan-test.workers.dev`), added parallel multi-spec synthesis, Chrome for Testing auto-discovery (`npm run demo` on port `4174`), and extracted the project to `PaulKinlan/spec-runtime` with `0` audit advisories and green CI."
related_labs:
  - title: "web + ai spec polyfill testbed"
    href: "/labs/platform-observability/spec-polyfill-browser/"
    note: "Splits Native Browser Pass vs. Polyfill Pass scores in pure page JS without CDP."
  - title: "browser environment broker"
    href: "/labs/delegated-authority/browser-environment-broker/"
    note: "Defines attenuated MessagePort delegation across browser Workers, local fences, and paired servers."
  - title: "model-gap live conformance probe"
    href: "/labs/platform-observability/model-gap-live-harness/"
    note: "Scores 25 native browser APIs against language model training cutoffs."
live_url: "https://spec-runtime-standalone.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/spec-runtime"
embed_height: 820
primitives:
  - "Chrome DevTools Protocol (Fetch.enable + Runtime.addBinding)"
  - "WebIDL (<script type=\"text/spec\">)"
  - "Subresource Integrity (sha384-<link>)"
  - "Lazy & Recursive JS Proxy"
  - "CSP sha256 Script Hash Patching"
  - "Two-Half Host Transports (node:vm + Swift Helpers)"
glossary:
  - term: "Chrome DevTools Protocol (CDP)"
    href: "https://chromedevtools.github.io/devtools-protocol/"
    summary: "Instrumentation protocol used here (`Fetch.enable`, `Page.addScriptToEvaluateOnNewDocument`, `Runtime.addBinding`, `Runtime.evaluate`) to intercept HTML responses and bridge renderer JS to Node."
  - term: "WebIDL"
    href: "https://webidl.spec.whatwg.org/"
    summary: "The interface definition language specifying browser API signatures, dictionaries, enums, callbacks, and `EventTarget` inheritance."
  - term: "Subresource Integrity (SRI)"
    href: "https://w3c.github.io/webappsec-subresource-integrity/"
    summary: "Cryptographic `sha384-...` digest verification pinned on `<link rel=\"capability-spec\">` elements before synthesizing external capability contracts."
  - term: "Compute Pressure Level 1"
    href: "https://w3c.github.io/compute-pressure/"
    summary: "The standard `PressureObserver` API exercised in `Frame Governor` to test lazy `<link rel=\"spec\">` Proxy materialization on first `observe()` call."
  - term: "Content Security Policy Level 3"
    href: "https://w3c.github.io/webappsec-csp/"
    summary: "Browser script execution policy; the CDP harness computes exact `sha256` hashes for each injected shim without loosening `'unsafe-inline'`."
  - term: "Chrome for Testing"
    href: "https://developer.chrome.com/blog/chrome-for-testing"
    summary: "Versioned Chromium test binary launched automatically via `--chrome-for-testing` with isolated user profiles and CDP control."
graduated_post: ""
---

## Under the hood

[Spec Runtime](https://github.com/PaulKinlan/spec-runtime) separates untrusted synthesized browser code from trusted host code across a **Two-Half Security Split**:

- **Untrusted browser half:** When CDP intercepts an HTML document (including any of the 25 variants at [spec-runtime-standalone.kinlan-test.workers.dev](https://spec-runtime-standalone.kinlan-test.workers.dev)), the pipeline checks its content-addressed cache (`(specHash, transport, schemaVersion, provider, model)`), synthesizes eager specs concurrently via `Promise.all`, verifies behavior inside an isolated `node:vm` contract sandbox, computes `sha256` hashes for strict CSP headers (`patchCspHeadersForInjectedScripts`), and injects the shim before page scripts run — or mounts a 0 ms lazy/recursive `Proxy` shell that synthesizes only when invoked.
- **Trusted host half:** Browser shims communicate strictly through CDP `Runtime.addBinding("__specHostRpc")` into 18 registered transports (backed on macOS by 6 compiled fixed-argv Swift helpers for CoreBluetooth GATT, AppKit haptics, `ProcessInfo` thermal state, Metal accelerator budgets, CoreGraphics HDR display geometry, and NaturalLanguage text analysis). Every host transport enforces origin allowlists, explicit consent, cooldowns, coarse bucket quantization, path containment (`PathEscapeError`), and unsafe operation refusals (`OperationRefused`, `ReservedHotkeyError`).
