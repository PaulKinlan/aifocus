# 01. Proxy & CDP Dev Trial Harness (`Fauxmium` + `Interceptium`)

This plan details how to evolve [Fauxmium](https://github.com/PaulKinlan/fauxmium) and [Interceptium](https://github.com/PaulKinlan/interceptium) into `devtrial`, a unified harness that tests proposed web platform features in a stock [Chrome for Testing](https://developer.chrome.com/blog/chrome-for-testing) binary over the [Chrome DevTools Protocol (CDP)](https://chromedevtools.github.io/devtools-protocol/) (or [WebDriver BiDi](https://w3c.github.io/webdriver-bidi/)) before modifying Chromium C++ code. This zero-compile harness (`< 100ms` script/proxy iteration, `~2s` agent bundle generation) serves as **Tier 1** of the two-tier spec compiler loop described in [05-llm-spec-prototyping-targets.md](./05-llm-spec-prototyping-targets.md).

## Architecture Overview

`fauxmium` already launches Chrome for Testing via Puppeteer with `pipe: true`, `enableExtensions: true`, per-target console/error listeners, `browser.installExtension(...)`, CDP `Extensions.setStorageItems`, and request interception across pages and popups. `interceptium` adds structured request/response hooks that transform headers, HTML, CSS, or POST bodies in flight.

Combining both into a manifest-driven Dev Trial loader yields a clean four-stage loop:

```mermaid
flowchart LR
  CLI["devtrial CLI Loader"] -->|"Launches with pipe: true and enableExtensions"| Chrome["Chrome for Testing"]
  Chrome -->|"CDP Fetch.requestPaused"| Proxy["Request and Response Rewriter"]
  Chrome -->|"Page.addScriptToEvaluateOnNewDocument"| Shim["Main-World WebIDL Shim"]
  Shim <-->|"Runtime.addBinding and MessagePort"| Sidecar["Local Sidecar Router"]
  Proxy -->|"Transforms HTML, CSS, and Headers"| Origin["Target Origin or Local Fixture"]
  Sidecar --> Cap["Capability and Native Adapters"]
  Sidecar --> Distiller["Telemetry Distiller (<= 4 KB)"]
  Sidecar --> SpecProbe["Code-to-Spec Prober and WPT Exporter"]
```

## Runtime Mechanics

### 1. Boot and Profile Isolation
- Launch Chrome for Testing with an ephemeral user-data directory (`devtrial run <pack>`), `pipe: true` (avoids exposing a raw DevTools TCP debugging port on localhost), and `enableExtensions: true`.
- Install a tiny helper extension automatically on boot (mirroring `fauxmium/browser.js`) for isolated-world telemetry, flag-status badge UI, and `postMessage` relay diagnostics without polluting page globals.
- Scope trial activation strictly to `devtrial.json`'s `origins` list (defaulting to `localhost`, `127.0.0.1`, or user-specified test domains) rather than mutating global browsing profiles.

### 2. HTTP and Markup Transformation (`CDP Fetch`)
Enable `Fetch.enable` with separate patterns for `Request` and `Response` stages:
- Request stage injects negotiation headers (e.g., `Accept: text/markdown` or experimental client hints), tests policy headers before servers adopt them, or forwards mock capability declarations.
- Response stage strips conflicting CSP directives only in explicit debug mode, injects experimental response headers (such as `Connection-Allowlist`, `Content-Usage`, or trial tokens), and runs streaming AST or PostCSS transforms (for example compiling proposed declarative HTML attributes like `<web-island>`, custom tags, or novel CSS syntax into standard Custom Elements, templates, and custom properties before Blink parses them).

### 3. Main-World WebIDL Shims (`Page.addScriptToEvaluateOnNewDocument`)
Register shims on every new document (including same-site and cross-site subframes via `Target.setAutoAttach({ autoAttach: true, waitForDebuggerOnStart: true, flatten: true })`) so experimental APIs exist before page modules evaluate:
- Tag every polyfilled interface with a non-enumerable symbol/marker (never miscounting shims as native engine support, preventing the false-positive bug fixed in [spec-polyfill-browser](../../content/labs/platform-observability/spec-polyfill-browser.md)).
- Freeze surface descriptors cleanly and emulate WebIDL argument coercion rules (`null`, `undefined`, numeric bounds, `AbortSignal` checks) so early caller ergonomics reflect real Blink bindings.

### 4. Private Control Channel (`Runtime.addBinding` vs. Extension World)
Instead of `page.exposeFunction` JSON-serializing unvalidated messages straight into Node functions on arbitrary origins, wire an explicit two-step channel:
- Register a page-origin check via `Runtime.addBinding({ name: "__devtrialCall" })` or an isolated-world extension content script exchanging a transferred `MessagePort`.
- Reject frames whose `location.origin` is outside `devtrial.json` `origins`, and pass structured payloads only against declared per-trial capability schemas.

## Trial Pack Manifest (`devtrial.json`)

Every experimental feature lives as a self-contained directory loadable by both humans (`npx devtrial run ./my-trial`) and CI harnesses:

```json
{
  "id": "declarative-transclude-v1",
  "version": "0.1.0",
  "expiresAt": "2027-03-01",
  "origins": ["http://localhost:*", "https://staging.example.test"],
  "httpRewrites": {
    "requestHeaders": { "Sec-Trial-Capabilities": "transclude=1" },
    "responseHeaders": { "Allow-Transclusion": "signed" },
    "htmlTransform": "./transforms/rewrite-transclude.js"
  },
  "documentStartShim": "./shims/transclude-webidl.js",
  "requiredCapabilities": [],
  "wptSuite": "./tests/wpt/*.html",
  "agentContractUrl": "./agents.md"
}
```

Mandatory fields prevent trial rot and model-cutoff drift:
- `expiresAt` forces CI and CLI warnings once a 90-day evaluation window ends.
- `agentContractUrl` points coding agents at the exact API contract, examples, and assertions via one file read.
- `wptSuite` pairs every prototype with executable `testharness.js` checks from day one.

## Fidelity Boundary Matrix

| Platform Surface | Proxy + CDP Fidelity | Why It Works or Breaks |
|---|---|---|
| HTTP headers, `Content-Usage`, `402` retries, `Vary` caching | High | Intercepted directly at `Fetch.requestPaused` / `Fetch.responsePaused` inside real Chromium networking |
| HTML sugar / new element attributes / microformats | High | Source transforms apply before Blink parses HTML, exercising real DOM trees and forms |
| Async `navigator.*` JS APIs and `AbortSignal` flows | High | Main-world `addScriptToEvaluateOnNewDocument` runs before author scripts with WebIDL error coercion |
| Declarative `<link rel="prefetch">` / speculative preloads | Fails | Speculative HTML preload scanners and network-service prefetches can bypass JS wrappers; native probe required |
| Cross-origin paint / opaque frame sizing | Fails | Browser engine refuses cross-origin pixel and layout reads by design; JS cannot emulate compositor isolation |
| Tight 60fps CSS layout cascade / intrinsic sizing | Low to Medium | `ResizeObserver` + `MutationObserver` loops introduce post-layout jank and extra frame latency |
| Raw UDP / QUIC / hardware drivers (Bluetooth GATT, USB) | Sidecar only | Browser refuses unbridged OS/socket calls; requires explicit adapter via Plan 03 escape hatch |

## Automated 100-App Stress Runner & Code-to-Spec Prober

Once a `devtrial.json` pack runs, two automated commands turn cheap demo generation into spec feedback:

### `devtrial stress --pack ./my-trial --dir ./stress-apps`
Runs a headless pool of Chrome for Testing contexts against 50 to 100 test web apps grouped into four mandatory fault buckets (see [04-test-matrix-and-labs-plan.md](./04-test-matrix-and-labs-plan.md)): Accessibility/RTL/360px overflow, Cross-Origin/CSP abuse, Main-thread LoAF (`> 50ms`) + detached DOM/listener leaks, and Platform Composition (`<dialog>`, Popover, Shadow DOM, `FormData`). Captures bounded `<= 4 KB` JSON packets per app using `PerformanceObserver`, `ReportingObserver`, and Accessibility Tree dumps, then aggregates failure counts across competing API designs (`Shape A` vs `Shape B`).

### `devtrial probe-spec --pack ./my-trial`
Inspects the live runtime shim across standard WebIDL torture vectors (`undefined` vs omitted args, `{ valueOf }` coercion, already-aborted `AbortSignal`, duplicate registration, frozen/tampered prototypes) and emits:
1. A machine-generated WebIDL snippet reflecting actual runtime types.
2. An Ambiguity Report flagging inconsistent `TypeError` vs `DOMException` throws, missing defaults, or unspecified ordering.
3. Starter `testharness.js` Web Platform Tests plus behavioral diffs between `v1` and `v2` packs.
