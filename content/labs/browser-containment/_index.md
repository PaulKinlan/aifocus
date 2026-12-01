---
title: "browser containment & sandbox boundaries"
seotitle: "Browser Containment & Sandbox Boundaries — Labs"
description: "Isolating untrusted text, storage slices, permissions, and bounded Wasm execution inside standard browser tabs."
date: 2026-12-01T10:01:00Z
track_order: 1
layer: "1. Execution Containment & Browser Security"
---

Same-Origin Policy isolates different websites, not untrusted text processed inside first-party browser loops. This track tests which native boundaries (opaque sandbox iframes, Connection-Allowlist headers, encrypted OPFS slices, fuel-metered Wasm, and Permissions-Policy) enforce real least privilege without server containers.
