---
title: "browser containment & sandbox boundaries"
seotitle: "Browser Containment & Sandbox Boundaries — Labs"
description: "Testing which built-in browser boundaries—sandboxed iframes, CSP, Connection-Allowlist, encrypted OPFS slices, and fuel-metered WebAssembly—actually isolate untrusted text and code inside standard tabs."
date: 2026-12-01T10:01:00Z
track_order: 1
layer: "1. Execution Containment & Browser Security"
---

The web's [Same-Origin Policy](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy) keeps separate websites apart, not untrusted text or generated scripts running inside your own browser app. Once external content executes inside a first-party tab, it can read shared storage, freeze the main thread, or leak data through `fetch()`, images, CSS URLs, and WebSockets.

The four experiments in this track measure which native browser primitives enforce real least privilege without booting remote server containers: opaque [`<iframe sandbox>`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox) frames, strict [Content Security Policy (CSP)](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP) and [Connection-Allowlist](https://wicg.github.io/connection-allowlists/) network locks, dual-origin buffer frames with revocable `MessagePort` capability bridges, per-folder encrypted [OPFS](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) slices, and fuel-metered [WebAssembly](https://developer.mozilla.org/en-US/docs/WebAssembly) VMs with instant binary rollback.
