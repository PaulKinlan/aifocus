---
title: "permission replay debugger"
seotitle: "Permission Replay Debugger"
description: "Permission state auditor, real HTTP Permissions-Policy restricted sandbox iframe, and ReportingObserver trace correlator exporting OPFS JSONL replay journals."
date: 2026-12-01T09:10:00Z
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "3. Identity, Permissions & Delegated Authority"
why: "When third-party scripts, widgets, or browser extensions run unattended inside a session and attempt to access camera, microphone, location, or clipboard APIs, developers rarely have an audit trail showing *which* script step triggered the check and whether HTTP policies actually blocked it. Correlating permission checks and policy violations into an exportable JSONL timeline makes least-privilege gaps inspectable before shipping."
inspiration_posts:
  - title: "my chrome extensions are just prompts"
    href: "/my-chrome-extensions-are-just-prompts/"
  - title: "agent-do: my agent loop"
    href: "/agent-do-my-agent-loop/"
hypothesis:
  claim: "Recording `navigator.permissions.query()`, `Permissions-Policy` frame blocks, and `ReportingObserver` violations into a structured JSONL trace makes unattended permission escalation inspectable before shipping."
  confirm_signal: "Restricted sandbox iframes trigger captureable `ReportingObserver` entries and match `Permissions.query()` state deltas cleanly inside the OPFS replay log."
  falsify_signal: "Silent browser permission denials or asynchronous third-party iframe requests leave gaps where no `ReportingObserver` record correlates the initiating call stack."
open_questions:
  - "Which APIs omit `ReportingObserver` reports when blocked by `Permissions-Policy` (`clipboard-read`, `geolocation`, USB/serial prompts)?"
  - "Can `PerformanceObserver` event timing and console instrumentation link permission requests back to specific script URLs?"
iterations:
  - date: "2026-12-01"
    summary: "Built Permissions API scanner, `/probe/restricted-policy` iframe test, OPFS JSONL journal, and developer code blueprint."
  - date: "2026-12-01"
    summary: "Reordered page around live permission replay and silent-denial gap telemetry, added pure-DOM syntax highlighting, hardened 700px responsive layout, and enforced no-cache headers on static assets."
related_labs:
  - title: "self-observing web fault bundler"
    href: "/labs/platform-observability/self-observing-web/"
    note: "Captures broader LoAF, CLS, and fetch regressions into JSON replay bundles."
live_url: "https://permission-replay-debugger.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/permission-replay-debugger"
embed_height: 740
primitives:
  - "Permissions API"
  - "Permissions-Policy"
  - "OPFS Journal"
  - "ReportingObserver"
related_posts:
  - title: "my chrome extensions are just prompts"
    href: "/my-chrome-extensions-are-just-prompts/"
  - title: "agent-do: my agent loop"
    href: "/agent-do-my-agent-loop/"
graduated_post: ""
---

## What this lab tests

[Permission Replay Debugger](https://permission-replay-debugger.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/permission-replay-debugger)) audits live [`navigator.permissions.query()`](https://developer.mozilla.org/en-US/docs/Web/API/Permissions_API) states, exercises a strict HTTP [`Permissions-Policy`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Permissions-Policy) iframe (`/probe/restricted-policy`), and correlates `ReportingObserver` violations into an exportable OPFS JSONL replay journal.
