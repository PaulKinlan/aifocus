---
title: "canonical multimodal ui"
seotitle: "Canonical Multimodal UI"
description: "Generate both keyboard-accessible HTML forms and WebMCP JSON tool schemas from one ACTION_DEFINITIONS contract—complete with conditional if/then rules, a shared FNV-1a hashed reducer, and an interactive Schema Drift toggle."
date: 2026-12-01T09:07:00Z
weight: 40
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "Whenever a team maintains a visual HTML form for humans and a separate JSON tool definition for automated assistants, the two inevitably drift out of sync—dropdown options, required fields, or length limits change in one surface and silently break in the other."
enables: "Single-schema HTML + [WebMCP](https://webmachinelearning.github.io/webmcp/) widgets: declare each action once in `ACTION_DEFINITIONS` and project it live into accessible [`FormData`](https://developer.mozilla.org/en-US/docs/Web/API/FormData) controls, Draft 2020-12 [`if/then` JSON Schema](https://json-schema.org/understanding-json-schema/reference/conditionals), and edge validation backed by one pure reducer."
how_it_works:
  - "Click **1. Submit Form as Human** and **2. Invoke Same Action via JSON WebMCP** to run the identical task creation through both tracks and confirm the sticky `fnv1a64` state hashes match (`===`)."
  - "Click **3. Trigger Whitespace & Schema Error** and **4. Probe Conditional Falsification (`escalate_incident`)** to verify that blank strings, invalid enums, and conditional `critical` severity rules fail identically across HTML forms, JSON tools, and `POST /api/validate-action`."
  - "Toggle **Simulate Schema Drift: Off -> On** to add a UI-only `\"urgent\"` priority option to the HTML form and watch parity break immediately when the canonical schema rejects it."
  - "Open the **Live Schema, Generated DOM & HTTP Wire Inspector** to compare the derived JSON Schema, generated `<form toolname=\"...\">` markup, and live Worker HTTP log."
inspiration_posts:
  - title: "web components are packaging for ai-generated ui"
    href: "/elements/"
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
hypothesis:
  claim: "Dynamically generating both semantic HTML forms (`FormData`, ARIA, `commandfor` invokers) and WebMCP JSON tool schemas—including conditional `if/then` fields—from one `ACTION_DEFINITIONS` module eliminates validation and state drift between human and machine interfaces."
  confirm_signal: "Running the same action (including conditional `escalate_incident` rules) through the generated HTML form or headless WebMCP console executes one shared reducer, matches native vs. schema validation, and produces byte-identical `fnv1a64` state hashes."
  falsify_signal: "Enabling **Simulate Schema Drift** shows how adding UI-only options or relaxed HTML constraints causes silent divergence, and complex multi-field UI workflows can still push teams toward custom client overrides."
glossary:
  - term: "WebMCP"
    href: "https://webmachinelearning.github.io/webmcp/"
    summary: "A web proposal for exposing structured page actions through declarative HTML attributes (`toolname`) or `navigator.modelContext.registerTool()`."
  - term: "JSON Schema (Draft 2020-12 & if/then)"
    href: "https://json-schema.org/understanding-json-schema/reference/conditionals"
    summary: "A machine-readable contract defining field types, enums, string lengths, and conditional requirements such as mandatory pager channels for critical incidents."
  - term: "FormData & Native Constraint Validation"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/FormData"
    summary: "Standard browser APIs for reading form submissions and running `form.checkValidity()` checks before applying state updates."
  - term: "Invoker Commands (commandfor / command)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/HTML_DOM_API/Invoker_commands"
    summary: "Declarative HTML button attributes that toggle popovers, open `<dialog>` modals, and dispatch custom commands with minimal script glue."
  - term: "ARIA Accessibility Tree"
    href: "https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA"
    summary: "Semantic roles and attributes (`aria-describedby`, `aria-invalid`, `role=\"tablist\"`) keeping generated controls usable via keyboard and screen readers."
  - term: "FNV-1a 64-bit Hash"
    href: "https://en.wikipedia.org/wiki/Fowler%E2%80%93Noll%E2%80%93Vo_hash_function"
    summary: "A fast, deterministic fingerprint computed over canonical JSON state to prove both tracks reached the exact same state."
open_questions:
  - "How cleanly can conditional rules (`if country != US show customs`) from `reactive-goal-ui` compile into `ACTION_DEFINITIONS` schemas?"
  - "Can native `<form>` validation + `ElementInternals` serve as the authoritative runtime schema read by `navigator.modelContext`?"
iterations:
  - date: "2026-12-01"
    summary: "Built split Human DOM vs. Headless WebMCP workbench with FNV-1a state-hash parity and published full verbatim `ACTION_DEFINITIONS` source at top of page."
  - date: "2026-12-01"
    summary: "Reordered the dual-modality workbench above setup docs for 700px embeds, added CSP-safe DOM syntax highlighting across code and HTTP wire panes, added keyboard tab navigation, and routed static assets through the Worker with `Cache-Control: no-cache` and 15 passing tests."
  - date: "2026-12-02"
    summary: "Replaced static markup with dynamic schema-driven DOM rendering, added conditional `escalate_incident` `if/then` validation, implemented native HTML vs. JSON Schema parity checks plus an interactive Parity Drift Toggle falsifier, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "backward-chaining goal-driven reactive ui"
    href: "/labs/reactive-prompts/reactive-goal-ui/"
    note: "Generates dynamic missing-input forms from constraint schemas."
  - title: "web + ai spec polyfill testbed"
    href: "/labs/platform-observability/spec-polyfill-browser/"
    note: "Runs conformance assertions across native and polyfilled WebMCP APIs."
live_url: "https://canonical-multimodal-ui.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/canonical-multimodal-ui"
embed_height: 740
primitives:
  - "ARIA Accessibility Tree"
  - "JSON Schema (if/then)"
  - "Invoker Commands"
  - "FormData"
  - "WebMCP"
graduated_post: ""
---

## Under the hood

[Canonical Multimodal UI](https://canonical-multimodal-ui.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/canonical-multimodal-ui)) imports one frozen ES module (`public/lib/canonical-schema.js`) identically in both the browser (`public/app.js`) and the Cloudflare Worker (`src/worker.ts`). From `ACTION_DEFINITIONS`, the client dynamically builds semantic `<form toolname="...">` elements (with ARIA error wiring, `toolparamdescription` attributes, and Invoker Command buttons) while simultaneously projecting Draft 2020-12 JSON Schema (`deriveJsonSchema()`) and [WebMCP](https://webmachinelearning.github.io/webmcp/) tool descriptors (`deriveWebMcpTools()`).

Both human `FormData` submissions (normalized through `coerceFormData()`) and headless JSON calls execute the same `validateActionArgs()` and `reduceState()` pipeline and hash the resulting state with `fnv1a64`. Turning on **Simulate Schema Drift** deliberately mutates only the HTML form (`priority="urgent"`, `minlength="1"`) to demonstrate how decoupled UI and tool schemas silently diverge.
