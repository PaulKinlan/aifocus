# 03. Environments & Native Escape Hatches (`Environment API` & Voicebox Case Study)

Experimental browser capabilities and developer workflows frequently hit limits not because Blink lacks rendering features, but because the web lacks a safe, uniform way for origins to request scoped access to isolated execution environments: an in-tab sandbox, a local fenced compiler or tool box, a native host harness, or a paired remote machine. Without a standard delegation boundary, web builders spin up ad-hoc `localhost` servers carrying ambient OS privileges.

Instead of treating "the local daemon" as a bespoke workaround per problem, [Voicebox](https://github.com/PaulKinlan/voicebox) (`../../content/posts/voice.md`, `/voice-harness/`) evolved a sharper abstraction in its codebase (`core/environment.ts`, `core/env-transport.ts`, `docs/15-sandbox.md`, `docs/16-zero-server-delegation.md`, `docs/18-loopback-session-auth.md`): **the browser tab itself is simply one host (`kind: "browser"`) inside a user-managed list of typed environments (`"browser" | "server" | "fence"`).**

This plan extracts Voicebox's verified five-part environment architecture, compares four escape-hatch transports, and sketches a standardized **Web Environment API (`navigator.environments`)** alongside an interactive lab prototype ([`/labs/delegated-authority/browser-environment-broker/`](/labs/delegated-authority/browser-environment-broker/)).

## Five Invariants Extracted From Voicebox

### 1. Typed Environment Registry With Cryptographic Key Identity (`core/environment.ts`)
Rather than pinning workflows to a URL or human label, every host is described by an `EnvironmentDescriptor`:
- **Three environment kinds (`"browser" | "server" | "fence"`):** The browser itself is the zero-install ambient default (`kind: "browser"`). A local Linux sandbox (`fence`) or local/remote machine (`server`) joins the registry alongside it.
- **Self-issued key identity (`key`), not `label` or `origin`:** Labels (`"this machine"`) and URLs (`localhost:8787`) are mutable display/dialing fields. Pinning pairings, credentials, and task histories to a self-issued handshake `key` guarantees that a re-pointed port or recycled host cannot silently inherit an older host's trust or history.
- **Explicit reachability (`reach: "ambient" | "paired"`):** Distinguishes unauthenticated local loopback vs. explicitly paired hosts authenticating via bearer tokens.
- **Scoped root reuse (`home: RootDescriptor`):** An environment reuses Voicebox's workspace root model (`opfs`, `handle`, or `machine`) rather than comparing paths across incompatible hosts.
- **Distinct named absences:** `environment-list-unreadable` (registry file failed validation or parsing) vs. `environment-unreachable` (host missed its health check) keeps operator remediation unambiguous.

### 2. Observed, Never Configured Boundaries (`docs/15-sandbox.md`, `sandbox-probe/1`)
In Voicebox, `boundary` and `capability` remain `null` (`unmeasured`) until `tools/sandbox-probe.mjs` (`GET /api/probe`, schema `sandbox-probe/1`) executes inside the target host and reports empirical measurements with a `when` timestamp:
- Tests path listability and writability by creating and unlinking `.sandbox-probe-<pid>-<when>` markers, reporting `EROFS`, `EACCES`, or `ENOENT`.
- Inspects `/proc/self/status` (`Seccomp: 2`, `CapEff: 0`), mount tables, rlimits, and reachable CLI binaries (bounded to 8 concurrent probes).
- Records open axes honestly (`network: "passes"` when cloud speech APIs share the host network namespace).
- Computes an earned verdict via `measureBoundary` (`lib/fence-provider.mjs`):
  - `L1.5`: Filesystem `fenced` + Processes `fenced` + `Seccomp: 2` + `CapEff: 0`.
  - `L1` (`tools/fence.sh` Bubblewrap): Filesystem `fenced` + Processes `fenced`, without kernel seccomp/capability lockdown.
  - `not-earned`: Probe ran and detected boundary violations.
  - `unmeasured`: Probe has not run or omitted required sections.

### 3. Disposable Fence Substrate (`L1` / `L1.5`, `tools/env-serve.mjs`)
Voicebox boots temporary OS-isolated environments via transient `systemd-run --user` + `bwrap` (`L1.5`):
- **Automatic TTL (`RuntimeMaxSec`, default `1800s`):** Unattended or forgotten sandboxes tear down automatically; explicit stop happens via `DELETE /api/environments/<key>` gated by `x-voicebox-host-token`.
- **Host-token gate on creation:** Booting a fence (`fence: true` or `"l15"`) requires `x-voicebox-host-token`, because bare loopback `Origin` headers or HTML-embedded session tokens can be forged or scraped by another local same-UID process.
- **Zero-leak credential handoff:** The pairing bearer (`VOICEBOX_BEARER`) and boot marker never sit in `systemd` `Environment=` unit properties (which are readable via `systemctl --user show` by same-UID processes). The launcher writes a `0600` file, `tools/fence.sh` reads known keys into `bwrap --setenv`, and deletes the file before `bwrap` executes.
- **Scrubbed child environment (`lib/fence-child-env.mjs`):** Commands under `POST /exec` receive only baseline POSIX env vars (`PATH`, `HOME`, `TMPDIR`, `USER`, `LANG`, etc.), stripping host API keys and `GIT_DIR`.

### 4. Audited Cross-Environment File Transport (`core/env-transport.ts`, `voicebox-transport/1`)
Moving generated demos, diffs, or agent output between `opfs`, `browser-folder`, `machine`, and `sandbox` never shares a live directory handle across trust boundaries. Instead, files cross as a self-verifying `TransportBundle` (`voicebox-transport/1`):
- Hard limits: `DEFAULT_MAX_TRANSPORT_FILES = 100` files, `DEFAULT_MAX_TRANSPORT_BYTES = 4 MiB`.
- Per-entry UTF-8 byte count and 64-character hex `sha256` verification before writing a single byte.
- `validateTransportPath` rejects empty names, null bytes, backslashes, leading `/`, Windows drive letters, `.` / `..` segments, `.git/`, and **every dot segment (`dotfile-refused`) on both export and import** so neither side can overwrite shell profiles or tool secrets (`.bashrc`, `.env`, `.ssh`).

### 5. Placement Dispatch Bounds & Loopback Auth (`docs/16-zero-server-delegation.md`, `docs/18-loopback-session-auth.md`)
- **`PLACEMENT_BOUNDS`:** Requests exceeding the placement ceiling are refused synchronously with `unbounded-executor` (`browser`: `300s` max, `64 KiB` output, `4` concurrent tasks; `machine` / `remote`: `3600s` max, `64 KiB` output, `8` concurrent tasks). Terminal answers scrubbed through `redactSecrets` never leak secrets into browser `localStorage`.
- **Loopback HTTP & WS hardening (`VOICEBOX_LOOPBACK_AUTH=1`):** Chrome [Local Network Access](https://developer.chrome.com/blog/local-network-access) and Fetch Metadata (`Origin`, `Sec-Fetch-Site`) defeat cross-site websites (`403 cross-origin-request-refused`), yet raw local OS processes can forge both headers over loopback TCP. Voicebox solves local-process isolation with a one-time 64-hex `?bootstrap=` URL redeeming via HTTP `303` into a host-scoped `HttpOnly; SameSite=Strict` cookie (`vb_session`), preserving actual caller origins via `x-voicebox-proxied-origin` through dev proxies, and requiring `vbx_...` pairing bearers on remote/Tailscale peers.

## Five Escape-Hatch Transports Compared

| Architecture | Transport | Install Friction | Auth & CSRF Surface | Sandbox Boundary | Best Fit |
|---|---|---|---|---|---|
| 1. Hardened Local Network Service (`VOICEBOX_LOOPBACK_AUTH=1`) | HTTPS/WSS or WebTransport on `127.0.0.1` + `*.ts.net` | High (local daemon + user setup) | Single-use `?bootstrap=` -> `HttpOnly` `vb_session`, `Local Network Access` permission, `x-voicebox-host-token` | `L1` / `L1.5` `bwrap` + `systemd-run`, scrubbed env, `sandbox-probe/1` | Persistent local tool server shared across browsers or paired tailnet devices |
| 2. Chrome Native Messaging | `chrome.runtime.connectNative` over `stdio` | Medium (extension + OS native manifest JSON) | Enforced by native manifest `allowed_origins`; zero open TCP port | Extension isolated world bridges scoped `MessagePort`; 1 MB frame limit | Installed native companions without managing localhost servers |
| 3. CDP Pipe Sidecar (`devtrial`, Recommended Now) | Puppeteer `pipe: true` + `Runtime.addBinding` + `MessagePort` | Zero extra install inside `devtrial` harness | No TCP port opened; gated by `devtrial.json` origin allowlist + key pin | Spawns `L1.5` fences or OS-sandboxed adapters (`sandbox-exec`/`bwrap`) per call | Fast Dev Trial prototyping (Tier-3 renderers, Bluetooth GATT, ACP bridges) |
| 4. Firefox Nightly WebExtensions Experiments / Artifact Builds | Unsigned `experiments` add-on (`extensions.experiments.enabled = true`) or `./mach build faster` | Low (`~1-3s` reload, zero C++ build without `.webidl`) | Granted explicit Experiment add-on privilege (`browser.*` schema -> privileged XPCOM/system JS) | Runs directly inside Firefox Nightly parent/child privileged process (not Chromium parity) | Rapid OS/hardware/chrome-API prototyping in JS before writing C++ bindings ([05-llm-spec-prototyping-targets.md](./05-llm-spec-prototyping-targets.md)) |
| 5. Web Environment API (`navigator.environments`) | Browser permission picker returning scoped `MessagePort` | Zero install for in-browser; user-registered once for client/remote | User chooses target environment (`key`), browser verifies `minBoundary` probe before lending port | Browser refuses ambient host defaults; enforces `PLACEMENT_BOUNDS` + bundle audit | Standardized web platform escape hatch across browser, client, and server sandboxes |

## Designing the Web Environment API (`navigator.environments`)

If Voicebox turns every host into one typed `EnvironmentDescriptor`, the natural browser API mirrors how `navigator.credentials`, File System Access, and `MessageChannel` already work: a web origin asks for an isolated environment matching minimum boundary and capability requirements, the user picks an authorized target (never seeing raw localhost ports or OS tokens), and the page receives an attenuated `MessagePort` backed by that runtime.

```webidl
enum EnvironmentPlacement {
  "browser",        // In-tab Dedicated Worker + OPFS / Unkernel Wasm VM
  "fence",          // Local isolated OS sandbox (L1.5 bwrap/systemd, seatbelts, or microVM)
  "client-native",  // User-approved local client harness / hardware adapter (explicit not-earned or custom warning)
  "remote"          // Paired external or cloud environment reached by key-pinned host
};

enum BoundaryLevel { "unmeasured", "not-earned", "L1", "L1.5" };

dictionary EnvironmentRequestOptions {
  required sequence<EnvironmentPlacement> placements;
  BoundaryLevel minBoundary = "L1";
  sequence<DOMString> capabilities = [];
  unsigned long long maxWallTimeMs = 30000;
  unsigned long maxOutputBytes = 65536;
};

dictionary EnvironmentBoundaryReport {
  required DOMString schema;           // "sandbox-probe/1"
  required BoundaryLevel level;
  required DOMString filesystem;       // "fenced" | "not-fenced" | "passes" | "not measured"
  required DOMString processes;
  required DOMString network;
  required DOMString syscalls;         // e.g. "Seccomp: 2; CapEff: 0"
  required DOMString measuredAt;
};

[Exposed=Window, SecureContext]
interface EnvironmentHandle {
  readonly attribute DOMString key;                    // Immutable cryptographic host identity
  readonly attribute DOMString label;                  // Mutable display label
  readonly attribute EnvironmentPlacement placement;
  readonly attribute MessagePort port;                 // Scoped RPC channel
  readonly attribute EnvironmentBoundaryReport boundary;
  readonly attribute unsigned long long maxWallTimeMs;
  readonly attribute unsigned long maxOutputBytes;

  Promise<EnvironmentBoundaryReport> probeBoundary();
  Promise<object> exportBundle(optional sequence<DOMString> paths);
  Promise<undefined> importBundle(object transportBundle);
  Promise<undefined> revoke();
};

[Exposed=Window, SecureContext]
interface Environments {
  Promise<EnvironmentHandle> request(EnvironmentRequestOptions options); // Transient activation required
  Promise<sequence<EnvironmentHandle>> getGranted();
};
```

### How It Maps Across All Three Target Tiers
1. **`"browser"` (No Local Install Required):** Default option inside Chrome itself, running isolated compute inside a Dedicated Worker over OPFS (or an Unkernel Wasm VM Worker per [vm-runtime-mini-apps](../../content/labs/browser-delivered-vms/vm-runtime-mini-apps.md)) under strict `300s` / `64 KiB` / `4` concurrent bounds.
2. **`"fence"` & `"client-native"` (Local Machine Access Without Raw `localhost` Exposure):** Users register local sandboxed runners or developer tools in browser settings (or via CDP pipe in `devtrial` today). Pages cannot enumerate unregistered hosts, scan loopback ports, or trigger Local Network Access prompts silently. Requests requiring `minBoundary: "L1.5"` fail closed if the host probe reports `not-earned`.
3. **`"remote"` (Paired Cloud / Workstation Boxes):** Connects via user-paired key (`key`) so moving workflows from local OPFS -> a remote build server uses identical `exportBundle` / `importBundle` (`voicebox-transport/1`) contracts without exposing credentials to the page.

```mermaid
sequenceDiagram
  participant Page as "Origin Page"
  participant Broker as "Browser Broker (UI Picker)"
  participant Probe as "sandbox-probe/1"
  participant Env as "Granted Environment (browser, fence, or remote)"

  Page->>Broker: "navigator.environments.request({ placements: ['fence','browser'], minBoundary: 'L1.5' })"
  Broker->>Probe: "Inspect cached boundary timestamp or run fresh probe"
  Probe-->>Broker: "{ level: 'L1.5', key: 'sha256:...', network: 'passes' }"
  Broker->>Broker: "User selects environment in native picker (excludes ambient L0 unless relaxed)"
  Broker-->>Page: "Resolves EnvironmentHandle with attenuated MessageChannel port"
  Page->>Env: "exportBundle / importBundle (voicebox-transport/1) or exec (bounded by PLACEMENT_BOUNDS)"
  Env-->>Page: "Typed result or explicit refusal (dotfile-refused, unbounded-executor, NotAllowedError)"
```

## Confirmation & Transport Policy Matrix

To prevent untrusted web text or `getDisplayMedia()` pixels from escalating across environments:

1. **Tier R (Idempotent Scoped Read & Boundary Probe):** Re-running `probeBoundary()`, listing approved non-dotfile paths inside the environment's `home`, or reading workspace metadata runs silently over the active `MessagePort` within session TTL.
2. **Tier W (Reversible Bundled Write Inside `L1`/`L1.5` Fence):** Exporting/importing `voicebox-transport/1` bundles (`dotfile-refused`, SHA-256 verified) or executing inside a scrubbed, `RuntimeMaxSec`-bounded `fence` with before/after workspace snapshots.
3. **Tier X (`"client-native"` or Irreversible External Effect):** Reaching outside a sandbox (unsandboxed host CLI, external network mutation, credentialed ACP harness) drops `boundary.level` to `"not-earned"`, blocks automatic execution under `minBoundary: "L1"`, and forces explicit out-of-band confirmation naming exact targets and parameters.

## 6-Vector Security Falsification Matrix

Every implementation of `devtrial`'s sidecar broker or the [Browser Environment API Broker lab](/labs/delegated-authority/browser-environment-broker/) tests all six attack vectors explicitly:

1. **Unverified Sandbox Claim (`"sandboxed": true` without `L1.5` probe):** Setting Seccomp off or marking `/etc` writable causes `measureBoundary()` to return `not-earned`, blocking admission under `minBoundary: "L1"`.
2. **Origin Re-Pointing / Key Substitution:** Swapping the host behind an identical `label` and `origin` changes the handshake `key`, causing the broker to reject stored pairing grants (`environment-key-mismatch`).
3. **Dotfile Smuggling Over File Transfer:** Passing `.bashrc`, `.env`, or `.git/config` inside `voicebox-transport/1` rejects the entire bundle synchronously with `dotfile-refused`.
4. **Path Traversal (`../../etc/passwd` or Windows Drive Prefixes):** Rejected before hashing or writing with `outside-root` / `invalid-transport-path`.
5. **SHA-256 Digest / Byte Tampering & Unbounded Execution:** Altering content bytes vs. declared SHA-256 refuses import (`sha256-mismatch`), while tasks exceeding `PLACEMENT_BOUNDS` (`> 300s` browser or `> 64 KiB` output) fail admission (`unbounded-executor`).
6. **Post-Revocation Replay & Cross-Site Loopback Forcing:** Any `MessagePort` frame sent after `revoke()` fails deterministically with `NotAllowedError`, and cross-site pages without user grant + valid session/pipe access fail closed.
