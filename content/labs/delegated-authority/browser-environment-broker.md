---
title: "browser environment api broker (navigator.environments)"
seotitle: "Browser Environment API Broker"
description: "Reference browser broker for delegating scoped MessagePort access across browser Workers, local L1.5 fences, native client harnesses, and remote servers with observed sandbox-probe/1 boundaries, PLACEMENT_BOUNDS, and SHA-256 voicebox-transport/1 bundles."
date: 2026-12-04T23:12:00Z
weight: 50
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "3. Identity, Permissions & Delegated Authority"
why: "When web applications need capabilities beyond the tab such as local filesystems outside OPFS, compilers, hardware, or agent harnesses, teams spin up ad-hoc localhost daemons with broad ambient OS privileges and per-app authentication hacks. Chrome Local Network Access rightly restricts silent public-to-loopback connections, leaving developers without a standard delegation boundary across browser sandboxes, local fences, and paired servers."
enables: "Treating the browser tab (`browser`), local OS sandboxes (`fence`), user-approved host tools (`client-native`), and paired remote servers (`remote`) as a single brokered registry (`navigator.environments`). Origins declare a minimum verified isolation boundary (`L1`, `L1.5`), users select an environment through a browser permission picker without exposing loopback URLs or credentials, and the origin receives one revocable `MessagePort` governed by placement execution bounds and SHA-256 audited file bundles."
how_it_works:
  - "Click **Request Environment (Open Picker)** to invoke `navigator.environments.request()` across selected placements (`browser`, `fence`, `client-native`, `remote`) and compare how `minBoundary: \"L1\"` excludes unverified or `not-earned` host environments."
  - "Select **This Browser Tab (Worker + OPFS)** in the picker to generate a non-extractable ECDSA P-256 fingerprint, transfer a real `MessageChannel` port into a Dedicated Worker (`/js/browser-env-worker.js`), and run a live `sandbox-probe/1` boundary check (`L1.5`)."
  - "Toggle **Break Fence Probe** or **Simulate Key Swap** in the registry table to observe how failing Seccomp/EROFS checks (`not-earned`) or swapping a host identity key (`environment-key-mismatch`) blocks admission even when `label` and `origin` stay unchanged."
  - "Run bounded execution and overflow probes (`Over-Deadline` and `Over-Output` -> `unbounded-executor`), revoke the active handle, and verify **Replay Revoked Port** rejects deterministically with `NotAllowedError`."
  - "Exercise the **Audited Transfer (`voicebox-transport/1`)** gate to verify clean Worker OPFS export/import with `SubtleCrypto` SHA-256 digests and fail-closed refusals for dotfile smuggling (`.bashrc`), traversal (`../../etc/passwd`), digest tampering, and over-budget file counts."
inspiration_posts:
  - title: "my voice harness is my new operating system"
    href: "/voice-harness/"
  - title: "the browser is the sandbox"
    href: "/the-browser-is-the-sandbox/"
  - title: "calling apis from the browser shouldn't mean exposing keys"
    href: "/dangerous/"
hypothesis:
  claim: "Unifying in-browser Workers, disposable L1.5 local fences, client-native harnesses, and remote paired machines behind one user-brokered `navigator.environments` API eliminates ad-hoc localhost discovery and binds every delegated `MessagePort` to observed `sandbox-probe/1` isolation levels, key-pinned identity, `PLACEMENT_BOUNDS`, and SHA-256 audited file bundles."
  confirm_signal: "Granting `browser` transfers a real `MessageChannel` port into a Dedicated Worker, executes `sandbox-probe/1`, enforces `300s` / `64 KiB` / `4` task placement limits, and round-trips `voicebox-transport/1` workspace files verified end-to-end with `crypto.subtle.digest(\"SHA-256\")`."
  falsify_signal: "Dropping fence isolation (`not-earned`) or swapping the host key at an unchanged `origin` (`environment-key-mismatch`) blocks admission or execution, while `.bashrc` (`dotfile-refused`), `../../etc/passwd` (`outside-root`), altered byte digests (`sha256-mismatch`), oversized transfers (`too-many-files`), and post-revocation replays (`NotAllowedError`) all fail closed."
open_questions:
  - "Which cross-OS sandbox primitive (`bwrap` + `systemd-run` on Linux, Seatbelt / lightweight VMs on macOS, AppContainer or WSL on Windows) gives portable `L1.5` parity behind a single `fence` contract?"
  - "What non-interruptive confirmation gesture works reliably for Tier X (`client-native`) side effects when the user drives an environment via voice or a background tab?"
iterations:
  - date: "2026-12-04"
    summary: "Built interactive `navigator.environments` reference broker with live Dedicated Worker `MessagePort` binding (`/js/browser-env-worker.js`), `sandbox-probe/1` boundary verification, key-substitution check, `PLACEMENT_BOUNDS` enforcement, and `voicebox-transport/1` SHA-256 bundle audit gate."
related_labs:
  - title: "vm runtime mini-apps"
    href: "/labs/browser-delivered-vms/vm-runtime-mini-apps/"
    note: "Runs Voicebox mini-apps inside an offline Unkernel Linux 7.x Dedicated Worker."
  - title: "passkey attenuated capabilities"
    href: "/labs/delegated-authority/passkey-agent-caps/"
    note: "Binds hardware passkey custody and P-256 capability limits to remote HTTP calls."
  - title: "browser ephemeral vm"
    href: "/labs/browser-containment/browser-ephemeral-vm/"
    note: "Provides fuel-metered WebAssembly execution and OPFS rollback inside browser Workers."
live_url: "/browser-environment-broker.html"
embed_height: 860
primitives:
  - "MessageChannel & MessagePort"
  - "Dedicated Web Workers"
  - "SubtleCrypto (ECDSA P-256 & SHA-256)"
  - "Origin Private File System (OPFS)"
  - "sandbox-probe/1 Boundary Model"
  - "voicebox-transport/1 Audited Bundles"
glossary:
  - term: "MessageChannel & transferable MessagePort"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/MessageChannel"
    summary: "Standard paired communication ports that can be transferred cleanly between a page and an isolated Dedicated Worker without exposing global objects."
  - term: "Web Workers API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API"
    summary: "Executes scripts in background threads with zero access to window or document DOM nodes, forming the browser placement isolation baseline."
  - term: "SubtleCrypto digest & key generation"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto"
    summary: "Web Crypto interface used here to derive immutable P-256 host identity fingerprints and verify per-file SHA-256 digests on every bundle transfer."
  - term: "Origin Private File System (OPFS)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system"
    summary: "Origin-scoped sandboxed storage accessed directly inside Dedicated Workers without sharing host disk paths across environments."
  - term: "Chrome Local Network Access"
    href: "https://developer.chrome.com/blog/local-network-access"
    summary: "Browser security restrictions gating requests from public web origins to loopback (`127.0.0.1`) or local-network services behind explicit user permissions."
graduated_post: ""
---

## Under the hood

[Browser Environment API Broker](/browser-environment-broker.html) implements the model derived from [Voicebox](https://github.com/PaulKinlan/voicebox) across three static assets in this repository (`static/browser-environment-broker.html`, `static/js/browser-environment-broker.js`, and `static/js/browser-env-worker.js`) running inside strict CSP (`default-src 'none'; script-src 'self'; worker-src 'self'`).

For the `"browser"` placement, clicking **Grant Scoped Port** creates a native `MessageChannel`, transfers `port2` directly into the Dedicated Worker `/js/browser-env-worker.js`, and computes a live `sandbox-probe/1` report (`typeof window === "undefined"`, `typeof document === "undefined"`, and `navigator.storage.getDirectory()` probe) alongside `SubtleCrypto` ECDSA P-256 fingerprint keys. Cross-environment file transfers reuse Voicebox's pure `voicebox-transport/1` rules (`<= 100` files, `<= 4 MiB`, per-file UTF-8 byte lengths, SHA-256 verification, and bilateral dotfile rejection) while execution gates enforce `PLACEMENT_BOUNDS` (`300s` for `browser`, `3600s` for `fence`/`remote`, `64 KiB` output caps) and fail closed on key substitution or handle revocation.
