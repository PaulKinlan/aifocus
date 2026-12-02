---
title: "permission replay debugger"
seotitle: "Permission Replay Debugger"
description: "Audit live browser permission states without popups, test Enforcing vs. Report-Only Permissions-Policy iframes, capture server-side violation batches, and replay exported .jsonl traces offline."
date: 2026-12-01T09:10:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "3. Identity, Permissions & Delegated Authority"
aliases:
  - "/labs/browser-containment/permission-replay-debugger/"
why: "When third-party scripts, embedded widgets, or browser extensions try to access camera, microphone, location, or USB APIs, standard JavaScript errors do not separate a user denial from an HTTP policy block or link the violation back to the script step that triggered it. Turning live permission checks and violation reports into a replayable audit log makes least-privilege gaps inspectable before shipping."
enables: "Developers can record, export, and re-import browser permission traces as plain `.jsonl` files, diff Enforcing vs. Report-Only `Permissions-Policy` rules offline before rolling out stricter headers, and measure silent browser denials that block a call without emitting a `ReportingObserver` event."
how_it_works:
  - "Click **Scan 6 Browser Permissions** to query `camera`, `microphone`, `geolocation`, `notifications`, `clipboard-read`, and `persistent-storage` via `navigator.permissions.query()` without triggering user popups."
  - "Click **Run 4 Blocked Probes in Iframe** to dispatch camera, microphone, geolocation, and WebUSB attempts inside `/probe/restricted-policy` and correlate captured `ReportingObserver` violations against silent reporting gaps."
  - "Click **Save & Verify OPFS Audit File** to persist `perm-journal.jsonl` to the browser's Origin Private File System, read it back, and check the line-by-line disk diff."
  - "Edit the **Editable Policy Matrix** (or import a saved `.jsonl` trace) and click **Compare Enforcing vs. Report-Only** or **Replay Stored Trace Against Policy** to see which recorded steps flip between allowed and blocked."
inspiration_posts:
  - title: "my chrome extensions are just prompts"
    href: "/my-chrome-extensions-are-just-prompts/"
  - title: "agent-do: my agent loop"
    href: "/agent-do-my-agent-loop/"
hypothesis:
  claim: "Correlating `navigator.permissions.query()`, Enforcing vs. Report-Only HTTP `Permissions-Policy` frame blocks, and `ReportingObserver` / `Reporting-Endpoints` reports into a portable `.jsonl` trace makes unattended permission escalation and silent reporting gaps inspectable before deployment."
  confirm_signal: "Restricted iframe probes emit captureable `ReportingObserver` and SQLite `ReportCollector` entries linked to initiating step IDs, Enforcing vs. Report-Only replay diffs isolate policy flips cleanly, and exported `.jsonl` traces re-import deterministically."
  falsify_signal: "Silent browser permission denials or uninstrumented third-party frames block calls while emitting zero `ReportingObserver` records, leaving blind spots measured under `Reporting Gaps`."
glossary:
  - term: "HTTP Permissions-Policy"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Permissions-Policy"
    summary: "An HTTP response header that allows or blocks sensitive browser APIs (camera, microphone, geolocation, USB) per document or iframe before scripts execute."
  - term: "Reporting-Endpoints"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Reporting-Endpoints"
    summary: "An HTTP header instructing the browser to POST structured violation batches (`application/reports+json`) asynchronously to a server collector."
  - term: "ReportingObserver"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/ReportingObserver"
    summary: "A client-side JavaScript observer that receives policy violation reports in real time so an app can match blocked calls to the step that caused them."
  - term: "Permissions API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Permissions_API"
    summary: "Provides `navigator.permissions.query()` to read whether a capability is `granted`, `denied`, or `prompt` without showing a permission dialog."
  - term: "Origin Private File System (OPFS)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system"
    summary: "Private, origin-scoped local file storage in the browser, used here to store, diff, and export newline-delimited JSON (`.jsonl`) audit traces."
  - term: "Cloudflare Durable Objects (ReportCollector)"
    href: "https://developers.cloudflare.com/durable-objects/"
    summary: "A per-session SQLite-backed edge endpoint collecting asynchronous browser violation reports at `/api/report/:runId`."
open_questions:
  - "Which APIs omit `ReportingObserver` reports when blocked by `Permissions-Policy` (`clipboard-read`, `geolocation`, USB/serial prompts)?"
  - "Can `PerformanceObserver` event timing and console instrumentation link permission requests back to specific script URLs?"
iterations:
  - date: "2026-12-01"
    summary: "Built Permissions API scanner, `/probe/restricted-policy` iframe test, OPFS JSONL journal, and developer code blueprint."
  - date: "2026-12-01"
    summary: "Reordered page around live permission replay and silent-denial gap telemetry, added pure-DOM syntax highlighting, hardened 700px responsive layout, and enforced no-cache headers on static assets."
  - date: "2026-12-02"
    summary: "Moved into Track 4 (`delegated-authority`), added `.jsonl` trace import alongside OPFS export, added Enforcing vs. Report-Only `Permissions-Policy` replay diffing, backed reporting endpoints with a SQLite `ReportCollector` Durable Object, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "self-observing web fault bundler"
    href: "/labs/platform-observability/self-observing-web/"
    note: "Captures broader LoAF, CLS, and fetch regressions into JSON replay bundles."
  - title: "passkey attenuated capabilities"
    href: "/labs/delegated-authority/passkey-agent-caps/"
    note: "Combines hardware passkey presence with delegated capability spend caps."
live_url: "https://permission-replay-debugger.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/permission-replay-debugger"
embed_height: 740
embed_allow: "camera; microphone; geolocation; clipboard-write"
primitives:
  - "Permissions API"
  - "Permissions-Policy (Enforcing & Report-Only)"
  - "OPFS JSONL Journal"
  - "ReportingObserver"
  - "Durable Object SQLite (ReportCollector)"
graduated_post: ""
---

## Under the hood

[Permission Replay Debugger](https://permission-replay-debugger.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/permission-replay-debugger)) combines live iframe header enforcement with offline trace replay:

- **Live probe frame & delegation toggles (`/probe/restricted-policy`):** the Worker serves configurable `Permissions-Policy` and `Permissions-Policy-Report-Only` headers plus a per-run `Reporting-Endpoints` sink. Inside the page, you can toggle `sandbox="allow-scripts"` (opaque `"null"` origin) and the parent `<iframe allow>` attribute to inspect how host delegation interacts with child HTTP headers.
- **Cross-frame violation correlation & server collection:** the probe frame registers a [`ReportingObserver`](https://developer.mozilla.org/en-US/docs/Web/API/ReportingObserver), serializes reports via `.toJSON()` before forwarding them over `postMessage`, and matches each violation to its initiating step by directive, frame origin, and timestamp delta. Simultaneously, browser-delivered `application/reports+json` batches land in the `ReportCollector` SQLite Durable Object.
- **Deterministic replay & OPFS `.jsonl` persistence:** `replayRun()` re-evaluates recorded or imported `.jsonl` entries against any edited Enforcing or Report-Only policy matrix without re-triggering browser hardware prompts, while OPFS writes and diffs `perm-journal.jsonl` locally.
