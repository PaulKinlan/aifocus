---
title: "permission replay debugger"
seotitle: "Permission Replay Debugger"
description: "Permission state auditor, Enforcing vs. Report-Only Permissions-Policy replay diffing, SQLite ReportCollector Durable Object, and OPFS JSONL trace import/export."
date: 2026-12-01T09:10:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "3. Identity, Permissions & Delegated Authority"
aliases:
  - "/labs/browser-containment/permission-replay-debugger/"
why: "When third-party scripts, widgets, or browser extensions run unattended inside a session and attempt to access camera, microphone, location, or clipboard APIs, developers rarely have an audit trail showing *which* script step triggered the check and whether HTTP policies actually blocked it. Correlating permission checks and policy violations into an exportable and re-importable JSONL timeline—and diffing Enforcing vs. Report-Only headers—makes least-privilege gaps inspectable before shipping."
inspiration_posts:
  - title: "my chrome extensions are just prompts"
    href: "/my-chrome-extensions-are-just-prompts/"
  - title: "agent-do: my agent loop"
    href: "/agent-do-my-agent-loop/"
hypothesis:
  claim: "Recording `navigator.permissions.query()`, Enforcing vs. Report-Only `Permissions-Policy` frame blocks, and `ReportingObserver` / `ReportCollector` violations into an importable JSONL trace makes unattended permission escalation inspectable before shipping."
  confirm_signal: "Restricted sandbox iframes trigger captureable `ReportingObserver` and SQLite `ReportCollector` DO entries, Enforcing vs. Report-Only replay diffs isolate blocked calls cleanly, and exported `.jsonl` traces re-import deterministically."
  falsify_signal: "Silent browser permission denials or asynchronous third-party iframe requests leave gaps where no `ReportingObserver` record correlates the initiating call stack."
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

## What this lab tests

[Permission Replay Debugger](https://permission-replay-debugger.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/permission-replay-debugger)) audits live [`navigator.permissions.query()`](https://developer.mozilla.org/en-US/docs/Web/API/Permissions_API) states, runs side-by-side Enforcing vs. Report-Only HTTP [`Permissions-Policy`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Permissions-Policy) replay diffs inside restricted iframes, persists browser violation reports in a SQLite `ReportCollector` Durable Object, and exports or re-imports `.jsonl` OPFS replay traces.
