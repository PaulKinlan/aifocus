---
title: "slice capability mesh"
seotitle: "Slice Capability Mesh"
description: "Local Service Worker capability URLs over per-slice AES-256-GCM encrypted OPFS folders, demonstrating path-traversal blocking, instant revocation, opaque-iframe isolation, and same-origin IndexedDB key risk."
date: 2026-12-01T09:02:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "1. Execution Containment & Browser Security"
why: "Standard browser storage APIs (`localStorage`, `IndexedDB`, and root [OPFS](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system)) grant whole-origin access: any script running on your site can read or overwrite sibling private folders. This lab tests a local [Service Worker](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API) broker that hands out narrow, revocable `/cap/<token>/<path>` URLs over per-slice encrypted files—and directly tests where same-origin encryption stops working without an opaque sandbox."
enables: "Least-privilege local storage for browser plugins, user scripts, and local AI tasks: grant a widget a short-lived, read-only or append-only URL restricted to `workspace/` with a max-use count and one-click revocation while `private/` stays encrypted under a separate key—all locally inside the browser with no file uploads."
how_it_works:
  - "Click **Seed OPFS & Mint /workspace Token** and **Fetch /cap/.../notes.md** to encrypt `private/`, `workspace/`, and `shared/` into local OPFS blobs (`opfs://vault/blob-<hash>.enc`) and verify an authorized `200 OK` read."
  - "Click **Run Escape & Write Probes** to test `../private/payroll.csv` path traversal and `POST` write escalation on a read-only token—both fail closed with `403` in the **Code & HTTP Wire Inspector**."
  - "Click **Revoke Active Token & Re-Fetch** to mark the token revoked inside the Service Worker and immediately observe `410 TOKEN_REVOKED`."
  - "Run the four buttons in the **4-Boundary Attack Lab** to verify raw OPFS ciphertext listing, opaque `<iframe sandbox=\"allow-scripts\">` `SecurityError` blocking over `MessageChannel`, cross-slice AES-256-GCM `OperationError`, and Attack #4's same-origin `IndexedDB` key risk."
inspiration_posts:
  - title: "my chrome extensions are just prompts"
    href: "/my-chrome-extensions-are-just-prompts/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
hypothesis:
  claim: "A Service Worker `/cap/<token>/<path>` broker keeps storage scoped per task ONLY when untrusted consumers run inside opaque origins and OPFS blobs are encrypted per slice behind salted hashed names."
  confirm_signal: "An opaque `<iframe sandbox=\"allow-scripts\">` throws `SecurityError` on `navigator.storage.getDirectory()`, raw OPFS disk enumeration shows only `blob-<hash>.enc` envelopes, and cross-slice decryption rejects with `OperationError`."
  falsify_signal: "Any same-origin script can open the shared `IndexedDB` key store (Attack #4) and decrypt sibling slice blobs directly from `navigator.storage.getDirectory()` when not isolated inside an opaque sandbox."
glossary:
  - term: "Origin Private File System (OPFS)"
    summary: "A fast, browser-managed local file system private to each web origin where this lab stores encrypted file slices without uploading bytes to a server."
    href: "https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system"
  - term: "Service Worker FetchEvent"
    summary: "A background script that intercepts `fetch(\"/cap/...\")` requests locally in the browser to enforce token permissions before reading or writing OPFS."
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API"
  - term: "Per-slice AES-256-GCM encryption"
    summary: "Authenticated encryption using a distinct non-extractable key per folder (`workspace`, `shared`, `private`) so one slice's key cannot decrypt another."
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/encrypt#aes-gcm"
  - term: "Opaque-origin sandbox (<iframe sandbox=\"allow-scripts\">)"
    summary: "An iframe assigned a unique throwaway origin (`null`) that throws `SecurityError` on direct OPFS and IndexedDB access, forcing reads through a brokered channel."
    href: "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox"
  - term: "MessageChannel capability bridge"
    summary: "A private two-way port pair transferred to the opaque iframe so it can request authorized files by token without touching browser storage directly."
    href: "https://developer.mozilla.org/en-US/docs/Web/API/MessageChannel"
  - term: "Shared same-origin IndexedDB"
    summary: "The browser database holding non-extractable `CryptoKey` handles—shared across same-origin scripts, which is why Attack #4 proves opaque sandboxing is required."
    href: "https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API"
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

## Under the hood

[Slice Capability Mesh](https://slice-capability-mesh.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/slice-capability-mesh)) runs capability enforcement entirely inside the browser via a module Service Worker (`public/sw.js`) backed by pure policy evaluation (`public/lib/cap-policy.js`) and Web Crypto vault helpers (`public/lib/vault-crypto.js`).

Seeding the vault writes five sample files across `private/`, `workspace/`, and `shared/` as AES-256-GCM encrypted envelopes under salted SHA-256 filenames (`opfs://vault/blob-<hash>.enc`) inside [OPFS](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system), using per-slice non-extractable keys stored in `IndexedDB`. Every `fetch("/cap/<token>/<path>")` request is checked locally for path traversal (`..`, `%2e%2e`, backslashes), allowed slice boundary, HTTP method (`read-only` vs. `read-append`), append byte cap, expiration TTL, remaining use budget, and revocation status. Untrusted consumers load in an opaque `<iframe sandbox="allow-scripts" src="/sandbox-consumer">` that receives a `MessageChannel` port for brokered reads; Attack #4 contrasts that isolation against a same-origin script reading the shared `IndexedDB` keystore directly.
