---
title: "canonical multimodal ui"
seotitle: "Canonical Multimodal UI"
description: "Harbour Goods self-service order return and support portal generating both accessible HTML forms and typed WebMCP tools from one ACTION_DEFINITIONS contract—complete with conditional fields, live order updates, and a 400 PARITY_DRIFT_ERROR simulator."
date: 2026-12-01T09:07:00Z
weight: 40
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "Whenever a checkout or returns page maintains a visual HTML form for customers and a separate JSON tool schema for automated assistants, the two inevitably drift out of sync—renaming `reason` to `returnReason` or requiring `receiptPhotoId` on one side causes `400 PARITY_DRIFT_ERROR` failures on the other."
enables: "Single-source HTML + [WebMCP](https://webmachinelearning.github.io/webmcp/) commerce portals: declare each order action (`request_refund`, `exchange_size`, `report_delivery_issue`) once in `ACTION_DEFINITIONS` and project it live into accessible [`FormData`](https://developer.mozilla.org/en-US/docs/Web/API/FormData) forms with conditional fields, Draft 2020-12 [`if/then` JSON Schema](https://json-schema.org/understanding-json-schema/reference/conditionals), and edge validation backed by one pure order reducer."
how_it_works:
  - "Inspect **Order #HG-4821** (*Coastal Waterproof Jacket £145* and *Merino Watch Beanie £38*, delivered 3 days ago) and use the **Request Refund**, **Exchange Size**, or **Report Damaged / Missing Parcel** tabs on the left—notice how conditional fields (`damageNote`, `receiptPhotoId`, `carrierRef`, `slaHours`) appear only when relevant."
  - "Click any of the three one-click customer requests in **AI Agent Driving This Page (WebMCP)** (*\"Return the damaged jacket and request a refund\"*, *\"Swap my beanie to size Large\"*, *\"Escalate missing parcel #HG-4821\"*) to invoke the live registered WebMCP tool against the same reducer and watch Order #HG-4821 update live to `Return Approved`, `Exchange Queued`, or `Escalated #INC-402`."
  - "Toggle **Simulate Parity Drift (Break Sync)** to rename `reason` to `returnReason` and require `receiptPhotoId` on the UI form while leaving the decoupled WebMCP tool on old fields—triggering a live `400 PARITY_DRIFT_ERROR`—then click **Restore Single-Source Spec** to repair both surfaces at once."
  - "Expand **Under the hood: Canonical ACTION_DEFINITIONS Schema, Reducer Hash & Trace** below the portal to inspect the derived JSON Schema, `fnv1a64` state-hash parity proof, generated `<form toolname=\"...\">` markup, and Cloudflare Edge Worker HTTP wire log."
inspiration_posts:
  - title: "web components are packaging for ai-generated ui"
    href: "/elements/"
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
hypothesis:
  claim: "Dynamically generating both semantic HTML order forms (`FormData`, ARIA, conditional `visibleWhen` inputs, `commandfor` invokers) and typed WebMCP JSON tool schemas—including conditional `if/then` rules—from one `ACTION_DEFINITIONS` module eliminates validation and schema drift between human and automated interfaces."
  confirm_signal: "Running refunds, size exchanges, and missing-parcel escalations on Order #HG-4821 through either the generated HTML form or the registered WebMCP agent tool executes one shared reducer, updates order status identically, and produces byte-identical `fnv1a64` state hashes."
  falsify_signal: "Enabling **Simulate Parity Drift (Break Sync)** demonstrates how renaming a single UI field (`reason` -> `returnReason`) or adding a required `receiptPhotoId` breaks decoupled agent calls with `400 PARITY_DRIFT_ERROR` until both surfaces derive from one contract."
glossary:
  - term: "WebMCP"
    href: "https://webmachinelearning.github.io/webmcp/"
    summary: "A web proposal for exposing structured page actions through declarative HTML attributes (`toolname`) or `navigator.modelContext.registerTool()`."
  - term: "JSON Schema (Draft 2020-12 & if/then)"
    href: "https://json-schema.org/understanding-json-schema/reference/conditionals"
    summary: "A machine-readable contract defining field types, enums, regex patterns, and conditional requirements such as mandatory damage notes and photo IDs when `reason === \"damaged\"`."
  - term: "FormData & Native Constraint Validation"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/FormData"
    summary: "Standard browser APIs for reading form submissions and running `form.checkValidity()` checks before applying order state updates."
  - term: "Invoker Commands (commandfor / command)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/HTML_DOM_API/Invoker_commands"
    summary: "Declarative HTML button attributes that toggle popovers, open `<dialog>` modals, and switch action tabs with minimal script glue."
  - term: "ARIA Accessibility Tree"
    href: "https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA"
    summary: "Semantic roles and attributes (`aria-describedby`, `aria-invalid`, `role=\"tablist\"`) keeping generated order controls usable via keyboard and screen readers."
  - term: "FNV-1a 64-bit Hash"
    href: "https://en.wikipedia.org/wiki/Fowler%E2%80%93Noll%E2%80%93Vo_hash_function"
    summary: "A fast, deterministic fingerprint computed over canonical JSON order state to prove the HTML FormData path and WebMCP JSON path reached the exact same state."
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
  - date: "2026-12-02"
    summary: "Rebuilt the UI as **Harbour Goods — Self-Service Order Return & Support Portal** (Order #HG-4821) with live status updates (`Delivered` -> `Return Approved`, `Exchange Queued`, `Escalated #INC-402`), conditional `visibleWhen` HTML form fields, 3 one-click WebMCP customer agent requests, a `400 PARITY_DRIFT_ERROR` break/restore simulator backed by Edge `/api/validate-action`, and a collapsible Under-the-Hood schema, hash, and trace drawer."
related_labs:
  - title: "backward-chaining goal-driven reactive ui"
    href: "/labs/reactive-prompts/reactive-goal-ui/"
    note: "Generates dynamic missing-input forms from constraint schemas."
  - title: "web + ai spec polyfill testbed"
    href: "/labs/platform-observability/spec-polyfill-browser/"
    note: "Runs conformance assertions across native and polyfilled WebMCP APIs."
live_url: "https://canonical-multimodal-ui.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/canonical-multimodal-ui"
embed_height: 760
primitives:
  - "ARIA Accessibility Tree"
  - "JSON Schema (if/then)"
  - "Invoker Commands"
  - "FormData"
  - "WebMCP"
graduated_post: ""
---

## Under the hood

[Harbour Goods — Canonical Multimodal UI](https://canonical-multimodal-ui.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/canonical-multimodal-ui)) imports one frozen ES module (`public/lib/canonical-schema.js`) identically in both the browser portal (`public/app.js`) and the Cloudflare Worker (`src/worker.ts`). From `ACTION_DEFINITIONS` (`request_refund`, `exchange_size`, `report_delivery_issue`), the client dynamically builds semantic `<form toolname="...">` elements—revealing conditional fields like `damageNote` and `receiptPhotoId` only when `reason === "damaged"`—while projecting Draft 2020-12 JSON Schema (`deriveJsonSchema()`) and [WebMCP](https://webmachinelearning.github.io/webmcp/) tool descriptors (`deriveWebMcpTools()`).

Both customer `FormData` submissions (normalized through `coerceFormData()`) and AI agent WebMCP tool invocations run through the same `validateActionArgs()` and `reduceState()` pipeline, update Order `#HG-4821` live, and verify byte-identical `fnv1a64` state hashes. Enabling **Simulate Parity Drift (Break Sync)** mutates the UI form to v2 field names (`returnReason`, unconditionally required `receiptPhotoId`) without updating the decoupled WebMCP tool schema so both client and Edge `POST /api/validate-action` return `400 PARITY_DRIFT_ERROR` until **Restore Single-Source Spec** brings both surfaces back into sync.
