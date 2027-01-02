---
title: "malleable extension studio"
seotitle: "Malleable Extension Studio — Fabric-Discoverable MV3 Extension Loop"
description: "Inspect, prompt-edit, sandbox-preview, fork, and export load-unpacked Chrome Manifest V3 extensions carrying _fabric/manifest.json SHA-256 digests and upstream PR URLs."
date: 2027-01-01T20:10:00Z
weight: 18
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "11. Malleable Software & Extensible Web Apps"
why: "The browser is already partly malleable through extensions, yet building, auditing, and editing a Chrome extension stays locked behind developer tooling. Inspired by [Prompt in a Box](/my-chrome-extensions-are-just-prompts/), this lab tests a browser-native loop where users inspect permissions, apply prompt-driven edits, preview the popup and target page in opaque sandboxes, and export a valid MV3 `.zip` carrying its own Fabric source manifest."
enables: "Shareable, auditable browser extensions that preserve their authoring prompt (`prompt.md`), recomputed SHA-256 file digests (`_fabric/manifest.json`), and upstream `/_fabric` PR endpoint inside every exported archive, alongside live permission escalation alerts before any edit applies."
how_it_works:
  - "Pick one of the three starter Manifest V3 extensions (`tab-sorter`, `reading-clipper`, `link-inspector`) and inspect its `manifest.json`, `prompt.md`, `popup.html`, `popup.js`, `content.js`, and WebCrypto-verified `_fabric/manifest.json` SHA-256 digests."
  - "Use the **Prompt-Edit Loop** (`POST /api/prompt-edit`) with one-click presets (`dark-mode`, `shortcut-badge`, `restrict-aifocus`, `escalate-demo`) or a free-form prompt powered by `@cf/deepseek-ai/deepseek-v4.1-flash-1214`."
  - "Inspect the line diff and **Permission Diff Card** highlighting added, removed, or escalated permissions (`<all_urls>`, `cookies`, `history`, `webRequest`) before clicking **Apply edit**."
  - "Test the extension popup and simulated `https://aifoc.us/lab` target page side by side inside opaque `/sandbox/runner.html` iframes bridged over dedicated `MessageChannel` ports simulating `chrome.storage.local` and `chrome.tabs`."
  - "Click **Export MV3 .zip** to build a zero-dependency load-unpacked Chrome extension archive (CRC32 + central directory + EOCD) including `_fabric/manifest.json`, fork it to `/extensions/:id/_fabric`, or send the edit upstream via `POST /_fabric/pull-requests`."
inspiration_posts:
  - title: "my chrome extensions are just prompts"
    href: "/my-chrome-extensions-are-just-prompts/"
  - title: "what if source control was built into the app?"
    href: "/fabric/"
hypothesis:
  claim: "Embedding a Fabric manifest (`_fabric/manifest.json` with SHA-256 digests, `prompt.md`, and upstream PR URL) inside every exported Manifest V3 extension gives users and agents a verifiable inspect, edit, diff, and fork loop without leaving the browser."
  confirm_signal: "All three starters pass MV3 validation and SHA-256 verification; permission-escalating edits trigger explicit risk deltas in both UI and PR records; forked extensions persist at `/extensions/:id/_fabric/source/live`; and exported `.zip` archives pass CRC32, central-directory, MV3 schema, and `_fabric/manifest.json` digest checks."
  falsify_signal: "Simulated `chrome.storage.local` and `chrome.tabs` RPCs inside opaque iframes cover only a subset of real Chrome extension APIs, so complex background service workers and cross-origin `declarativeNetRequest` rules still require testing in Chrome itself."
glossary:
  - term: "Chrome Extensions Manifest V3"
    href: "https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3"
    summary: "Current Chrome extension specification defining declarative permissions, host permissions, content scripts, and action popups."
  - term: "Fabric (stevekrouse.com/fabric)"
    href: "https://stevekrouse.com/fabric"
    summary: "HTTP protocol pattern adapted here to embed `_fabric/manifest.json`, SHA-256 file maps, and PR URLs directly inside exported extension bundles."
  - term: "WebCrypto SHA-256 (SubtleCrypto.digest)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest"
    summary: "Browser cryptographic hash API used to verify extension source files and recompute `_fabric/manifest.json` before ZIP export."
  - term: "Channel Messaging API (MessageChannel)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/MessageChannel"
    summary: "Two-port channel connecting the host studio to opaque sandboxed popup and target-page preview frames without matching `\"null\"` origins."
  - term: "Prompt in a Box (source)"
    href: "https://github.com/PaulKinlan/prompt-in-a-box"
    summary: "Earlier Chrome extension prototype that re-exported standalone extensions from an editable `prompt.md` specification."
open_questions:
  - "How should Chrome or a future malleable browser surface `_fabric/manifest.json` directly inside `chrome://extensions` so users can inspect or prompt-edit any installed extension?"
  - "Can signed extension forks propagate narrowed host permissions automatically when an upstream PR tries to broaden `<all_urls>`?"
  - "What minimal subset of `chrome.*` APIs belongs inside the browser-hosted preview bridge before offering a real test-runner tab?"
iterations:
  - date: "2027-01-01"
    summary: "Deployed `malleable-extension-studio` on Cloudflare Workers + SQLite Durable Object (`ExtensionStudioStore`) with 3 starter MV3 extensions (`tab-sorter`, `reading-clipper`, `link-inspector`), permission escalation diffing, preset and live `@cf/deepseek-ai/deepseek-v4.1-flash-1214` prompt editing, opaque `MessageChannel` previews, zero-dependency CRC32 `.zip` exporter embedding `_fabric/manifest.json`, and `11/11` passing tests."
related_labs:
  - title: "smooth-ramp bridge lab"
    href: "/labs/malleable-software/fabric-smooth-ramp-lab/"
    note: "Explores the same permission-review-then-fork ramp for web apps rather than browser extensions."
  - title: "fabric protocol lab"
    href: "/labs/malleable-software/fabric-protocol-lab/"
    note: "Tests the core `/_fabric` HTTP discovery contract and SHA-256 verification."
  - title: "malleable worker plugin shell"
    href: "/labs/agent-meshes/malleable-worker-shell/"
    note: "Compares capability-attenuated plugin sandboxes across HTTP Workers, `blob:` Workers, and opaque iframes."
live_url: "https://malleable-extension-studio.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/malleable-extension-studio"
embed_height: 820
primitives:
  - "Manifest V3 Permission Diffing"
  - "Embedded _fabric/manifest.json"
  - "Workers AI Prompt-Edit Loop"
  - "Opaque MessageChannel chrome.* Bridge"
  - "Zero-Dep CRC32 MV3 .zip Exporter"
  - "SQLite DO Extension Forks & PRs"
graduated_post: ""
---

## Architecture & verified live checks

[Malleable Extension Studio](https://malleable-extension-studio.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/malleable-extension-studio)) packages the full extension authoring loop into one Cloudflare Worker + SQLite Durable Object (`ExtensionStudioStore`) with zero raw HTML sinks across the host studio, sandbox runner, and all three starter extensions:

- **Embedded Fabric metadata:** Every exported `.zip` recomputes `_fabric/manifest.json` with SHA-256 hashes for sibling files (`manifest.json`, `prompt.md`, `popup.html`, `popup.js`, `content.js`) plus the upstream `/_fabric` URL, while the server's `/_fabric/source/live` map hashes all 18 files including `_fabric/manifest.json` itself.
- **Direct `/sandbox/runner` serving:** The Worker serves `/sandbox/runner.html` directly (avoiding Cloudflare Assets' trailing-slash redirect) under `CSP: sandbox allow-scripts; default-src 'none'; connect-src 'none'; form-action 'none'`.
- **Verified live results (`2027-01-01`):** `GET /`, `/sandbox/runner.html`, `/_fabric` (text + JSON), `/_fabric/source/live` (18 files, `X-Content-Type-Options: nosniff`), and `/_fabric/data/live` all return HTTP `200`. `POST /api/prompt-edit` succeeded in both `preset` mode (`dark-mode`, 4 diffs, `risk: none`) and `ai` mode (`@cf/deepseek-ai/deepseek-v4.1-flash-1214`). `POST /api/extensions` forked `tab-sorter-smoke-d9ced8fe` (`201`, 6 files, matching SHA-256), and `POST /_fabric/pull-requests` adding `cookies` flagged `risk: critical` with `escalated: cookies`.
- **ZIP archive validation:** `npm test` (`11/11` passing) verifies CRC32 test vectors, parity between `src/zip.ts` and `public/zip-browser.js`, `PK` local/central/EOCD headers, MV3 `manifest.json` validity, and matching `_fabric/manifest.json` digests for all three starters.
