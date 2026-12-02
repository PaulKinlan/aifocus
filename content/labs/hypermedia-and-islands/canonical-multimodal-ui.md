---
title: "canonical multimodal ui"
seotitle: "Canonical Multimodal UI"
description: "Single declarative action schema dynamically rendering keyboard-accessible HTML/FormData controls (including conditional if/then fields) and WebMCP JSON tool descriptors backed by one shared FNV-1a hashed reducer and a live Parity Drift Toggle."
date: 2026-12-01T09:07:00Z
weight: 40
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "Whenever teams build a visual HTML form for humans and a separate JSON tool definition for an automated assistant, the two surfaces drift out of sync—enums, required fields, or validation rules change in one place and silently break in the other. Generating both the human DOM controls and the machine-callable schema dynamically from one shared reducer guarantees identical validation and state transitions."
inspiration_posts:
  - title: "web components are packaging for ai-generated ui"
    href: "/elements/"
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
hypothesis:
  claim: "Dynamically generating semantic HTML forms (`FormData`, ARIA, `commandfor` invokers) and WebMCP JSON tool descriptors from one declarative `ACTION_DEFINITIONS` object—including conditional `if/then` schemas—eliminates drift between human UI and machine tool execution."
  confirm_signal: "Dispatching an identical action (including conditional `escalate_incident` rules) through the dynamically rendered HTML form UI or the headless WebMCP console executes the same shared reducer, passes native vs. schema validation parity, and produces byte-identical FNV-1a state hashes."
  falsify_signal: "Enabling the Parity Drift Toggle demonstrates how decoupling UI validation from tool schemas produces silent enum/constraint divergence, and complex visual grouping constraints can still push teams toward UI-only overrides."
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

## What this lab tests

[Canonical Multimodal UI](https://canonical-multimodal-ui.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/canonical-multimodal-ui)) dynamically renders both semantic ARIA/`FormData` HTML controls (with Invoker `commandfor` actions) and [WebMCP](https://webmachinelearning.github.io/webmcp/) JSON tool schemas from one declarative `ACTION_DEFINITIONS` contract—including conditional `escalate_incident` `if/then` fields—backed by an FNV-1a hashed reducer, native-vs-schema validation parity checks, and an interactive **Parity Drift Toggle** demonstrating how decoupled UI and tool schemas break.
