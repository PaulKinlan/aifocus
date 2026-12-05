---
title: "an environment api for the web: delegating cleanly across browser, client, and server sandboxes"
slug: environments-web-escape-hatch
description: "Why ad-hoc localhost daemons break the browser's security model, how Voicebox's typed environments (browser, fence, server) point toward a unified Web Environment API, and what navigator.environments could look like."
date: 2026-12-04T23:12:00Z
draft: true
authors:
  - paulkinlan
---

On the open web, [the browser is the sandbox](/the-browser-is-the-sandbox/). Visiting a URL gives a site strict origin isolation, OPFS private storage, Dedicated Workers, and capability prompts without touching your machine.

Every time a web application needs something beyond that sandbox, such as compiling code locally, reading a host directory outside a picked folder handle, driving Bluetooth GATT hardware directly, or running an external CLI harness, web engineers fall back to the same messy escape hatch: tell the user to install a `localhost` daemon and hope every CORS rule, TLS certificate, and auth token holds together. Chrome [Local Network Access](https://developer.chrome.com/blog/local-network-access) rightly cracks down on silent requests to `127.0.0.1` from public sites, leaving developers with extra permission prompts and no shared platform abstraction.

While building [Voicebox](https://github.com/PaulKinlan/voicebox) ([my voice harness is my new operating system](/voice-harness/)), I started with one local Node daemon too. Once the project grew across OPFS workspaces, Linux sandboxes, and remote boxes, a clearer idea emerged in the codebase (`core/environment.ts` and `core/env-transport.ts`): **the browser tab is not talking to "a daemon"; the browser is simply one environment (`browser`) inside a user-managed list of typed execution hosts.**

## The browser is just one environment

Most tasks never need a local server at all. Running compute inside a Dedicated Worker over OPFS (or booting a full Linux userland in WebAssembly, as tested in [vm runtime mini-apps](/labs/browser-delivered-vms/vm-runtime-mini-apps/) and [browser ephemeral vm](/labs/browser-containment/browser-ephemeral-vm/)) gives web pages an isolated execution environment on load with zero installation.

When an app genuinely needs capabilities outside the tab, Voicebox models three distinct targets behind the same descriptor:

1. A `browser` environment executing in-page or inside a Worker against OPFS or a picked directory handle.
2. A `fence` environment running as a disposable Linux sandbox (`bwrap` + transient `systemd-run` units) with automatic expiry and scrubbed environment variables.
3. A `server` environment representing either an approved native host or a paired remote workstation reached by key-pinned credentials.

Once every target shares one descriptor, delegation stops looking like per-app `localhost` plumbing and starts looking like a clean browser broker problem, much like avoiding leaked secrets in [calling apis from the browser shouldn't mean exposing keys](/dangerous/).

## Five properties that make an environment safe to delegate

### 1. Key-pinned identity, never mutable hostnames or ports

Host labels (`"this machine"`) and URLs (`127.0.0.1:8787`) get reused whenever ports shift or processes restart. If pairings or approvals attach to an origin string, a replacement process on the same port can silently inherit an earlier host's trust. Every environment must bind pairings, task logs, and credentials to a cryptographic handshake key (`key`), refusing execution on mismatch (`environment-key-mismatch`) even when label and origin appear unchanged.

### 2. Observed, never configured boundaries

Declaring `"sandboxed": true` in config proves nothing. In Voicebox, an environment's `boundary` stays `unmeasured` until a self-probe (`sandbox-probe/1`) attempts real marker writes to prove `EROFS`/`EACCES` on system paths, inspects `Seccomp` and `CapEff` status, checks active namespaces, and stamps a freshness timestamp. Open axes such as shared outbound networking stay recorded honestly as `passes`, and only probes passing kernel and filesystem checks earn `L1` or `L1.5`. Any browser Environment API must expose that observed probe report directly in its permission sheet.

### 3. Placement-enforced execution bounds

Each placement carries explicit admission ceilings enforced before dispatch: tighter walls and smaller concurrency limits for in-tab `browser` execution (`300s`, `64 KiB` output, `4` concurrent tasks in Voicebox) and longer windows for fenced or remote builds (`3600s`, `64 KiB`, `8` concurrent tasks), failing synchronously with `unbounded-executor` when callers ask past those caps.

### 4. Audited cross-environment file transfers instead of shared handles

Handing a raw directory handle or disk path across isolation boundaries collapses containment. Moving code or outputs between `browser` OPFS, local `fence` homes, and `remote` hosts should pass through self-verifying transfer bundles (`voicebox-transport/1`): fixed file count and total byte limits (`<= 100` files, `<= 4 MiB`), per-entry UTF-8 byte lengths paired with SHA-256 digests verified prior to writing, and hard blocks on path traversal (`outside-root`) plus dotfile smuggling (`dotfile-refused`) for `.bashrc`, `.env`, or `.git` on both export and import.

### 5. Defense against local processes, not just cross-site tabs

HTTP `Origin` and `Sec-Fetch-Site` headers defeat cross-site websites trying to hit loopback endpoints, yet raw local OS processes on the same machine can forge HTTP headers over TCP trivially. Voicebox solved this with host tokens for spawning sandboxes, pre-exec deletion of `0600` credential files so secrets never sit in readable `systemd` unit properties, and single-use bootstrap tickets exchanged via HTTP `303` into host-scoped `HttpOnly; SameSite=Strict` cookies (`vb_session`). A browser-native broker removes the need for each app developer to implement that hardening manually because the browser mediates port creation itself.

## Sketching a Web Environment API (`navigator.environments`)

If the browser mediates environment selection the way it already mediates hardware devices, passkeys, and directory pickers, a web origin never touches `127.0.0.1` ports, host tokens, or OS paths directly:

```webidl
enum EnvironmentPlacement {
  "browser",        // In-tab Dedicated Worker + OPFS / Wasm VM
  "fence",          // Disposable local OS sandbox (L1.5 bwrap/systemd, microVM, Seatbelt)
  "client-native",  // User-approved local harness or hardware bridge (explicit not-earned flag)
  "remote"          // Paired external or cloud host pinned by handshake key
};

enum BoundaryLevel { "unmeasured", "not-earned", "L1", "L1.5" };

dictionary EnvironmentRequestOptions {
  required sequence<EnvironmentPlacement> placements;
  BoundaryLevel minBoundary = "L1";
  sequence<DOMString> capabilities = [];
  unsigned long long maxWallTimeMs = 30000;
  unsigned long maxOutputBytes = 65536;
};

[Exposed=Window, SecureContext]
interface EnvironmentHandle {
  readonly attribute DOMString key;
  readonly attribute DOMString label;
  readonly attribute EnvironmentPlacement placement;
  readonly attribute MessagePort port;
  readonly attribute EnvironmentBoundaryReport boundary;

  Promise<EnvironmentBoundaryReport> probeBoundary();
  Promise<object> exportBundle(optional sequence<DOMString> paths);
  Promise<undefined> importBundle(object transportBundle);
  Promise<undefined> revoke();
};

[Exposed=Window, SecureContext]
interface Environments {
  Promise<EnvironmentHandle> request(EnvironmentRequestOptions options);
  Promise<sequence<EnvironmentHandle>> getGranted();
};
```

During transient user activation, `navigator.environments.request()` opens a browser picker listing environments matching `placements` and clearing `minBoundary`. Selecting a target binds an attenuated `MessagePort` directly to that sandbox or paired host, keeps active grants revocable in Page Info, and rejects any post-revocation RPC with `NotAllowedError`. Notice how cleanly that composes with capability tokens tested in [passkey attenuated capabilities](/labs/delegated-authority/passkey-agent-caps/) and experimental browser testing discussed in [how might a browser be developed?](/how-might-a-browser-be-developed/).

## Try the Environment API broker live

I built a standalone reference implementation in the [browser environment broker lab](/labs/delegated-authority/browser-environment-broker/) backed by a real Dedicated Worker (`/js/browser-env-worker.js`), `MessageChannel` port transfers, non-extractable ECDSA P-256 key fingerprints, live `sandbox-probe/1` checks, and full SHA-256 `voicebox-transport/1` bundle verification.

{{< iframe "/browser-environment-broker.html?embed=1" "860" "Interactive Browser Environment API Broker lab" >}}

## Three open platform questions

Standardizing this surface still leaves three genuinely hard engineering problems open:

1. Cross-OS fence parity: Linux gives clean lightweight containment with user namespaces, Bubblewrap, and `systemd-run`, whereas macOS and Windows need equivalent zero-friction primitives (Seatbelt / lightweight VM containers on macOS, AppContainer or WSL isolation on Windows) before `"fence"` behaves uniformly everywhere.
2. Uninterrupted Tier X confirmation: When an unsandboxed `client-native` bridge receives untrusted web content in the same loop as file or mail side effects, prompting clearly without breaking voice or asynchronous workflows remains unsolved.
3. Discovery and pairing UX for `"remote"`: Registering paired workstations into the browser settings UI cleanly without reproducing raw certificate setup or URL copy-pasting needs concrete experimentation.
