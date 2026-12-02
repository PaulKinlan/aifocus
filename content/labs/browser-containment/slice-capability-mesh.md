---
title: "slice capability mesh"
seotitle: "Slice Capability Mesh"
description: "OPFS + Service Worker FetchEvent capability broker minting scoped read-only or read-append URL tokens with per-slice AES-256-GCM encryption, opaque sandbox isolation, and Attack #4 IDB key-extraction probing."
date: 2026-12-01T09:02:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "1. Execution Containment & Browser Security"
why: "Granting scripts or plugins access to browser storage normally exposes an entire origin's `localStorage` or `IndexedDB`, making folder-level isolation hard to enforce. This lab mints narrow, revocable `/cap/<token>/...` Service Worker URLs scoped to specific OPFS subdirectories without leaking sibling folders."
inspiration_posts:
  - title: "my chrome extensions are just prompts"
    href: "/my-chrome-extensions-are-just-prompts/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
hypothesis:
  claim: "A Service Worker `/cap/<token>/<path>` broker keeps storage scoped per task ONLY when untrusted consumers are isolated in opaque origins and OPFS blobs are encrypted per slice behind salted hashed names."
  confirm_signal: "Opaque `<iframe sandbox=\"allow-scripts\">` throws `SecurityError` on `navigator.storage.getDirectory()`, page disk enumeration shows only `blob-<hash>.enc` envelopes, and cross-slice decryption rejects with `OperationError`."
  falsify_signal: "Any same-origin script can open the shared `IndexedDB` key store (Attack #4) and decrypt sibling slice blobs directly from `navigator.storage.getDirectory()` when not isolated inside an opaque sandbox."
open_questions:
  - "What happens to UX and throughput when large binary files stream through AES-GCM chunk encryption inside `sw.js`?"
  - "When will browsers ship Service-Worker-private storage buckets (`StorageBucket`) so page scripts never share an OPFS directory tree or IndexedDB key handle with the broker?"
iterations:
  - date: "2026-12-01"
    summary: "Initial deployment: OPFS directories + Service Worker `FetchEvent` capability URLs with traversal and write-escalation guards."
  - date: "2026-12-01"
    summary: "Added per-slice non-extractable AES-256-GCM keys, salted SHA-256 opaque blob IDs (`opfs://vault/`), `<iframe sandbox=\"allow-scripts\">` attack probe, and CSP-safe syntax highlighting."
  - date: "2026-12-01"
    summary: "Moved the interactive OPFS vault workbench above the setup blueprint for 700px embeds, updated setup snippets to match AES-256-GCM vault decryption, and routed all static CSS/JS assets through the Worker with `no-cache` headers (29 passing checks)."
  - date: "2026-12-02"
    summary: "Added Attack #4 contrasting same-origin `IndexedDB` key handle extraction against opaque `<iframe sandbox=\"allow-scripts\">` isolation, shipped focus-safe live DOM updates, dark mode, `?embed=1` height bridging, and responsive `@container` diagrams."
related_labs:
  - title: "agent containment lab"
    href: "/labs/browser-containment/agent-containment-lab/"
    note: "Tests why omitting `allow-same-origin` on sandbox iframes is required for origin isolation."
  - title: "csp & iframe sandbox studio"
    href: "/labs/browser-containment/csp-iframe-sandbox-studio/"
    note: "Benchmarks opaque-origin framing and cross-origin buffer isolation across 14 live probes."
  - title: "malleable worker plugin shell"
    href: "/labs/agent-meshes/malleable-worker-shell/"
    note: "Applies similar narrow capability checks to worker UI slots."
live_url: "https://slice-capability-mesh.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/slice-capability-mesh"
embed_height: 760
primitives:
  - "OPFS"
  - "Service Worker FetchEvent"
  - "AES-256-GCM"
  - "IndexedDB"
  - "ReadableStream"
  - "URL Capability Tokens"
graduated_post: ""
---

## What this lab tests

Granting a page or embedded script ambient origin storage (`localStorage`, `IndexedDB`, or full storage roots) exposes unrelated secrets across tasks. How do native browser primitives enforce per-task least-privilege file access instead?

[Slice Capability Mesh](https://slice-capability-mesh.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/slice-capability-mesh)) seeds encrypted slices inside [Origin Private File System (OPFS)](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) (`private/`, `workspace/`, `shared/`), mints short-lived capability tokens tied to `/cap/<token>/<path>` routes, and enforces directory containment, read-only vs. read-append permissions, path-traversal rejection (`../`), max read counts, and immediate revocation inside a [Service Worker](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API) `FetchEvent` broker. Attack #4 explicitly demonstrates why non-extractable `CryptoKey` handles in `IndexedDB` still require opaque `<iframe sandbox="allow-scripts">` isolation to stop same-origin callers from invoking sibling decrypt handles directly, while keeping interactive updates focus-safe.
