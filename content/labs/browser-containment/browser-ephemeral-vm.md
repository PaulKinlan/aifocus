---
title: "browser ephemeral vm"
seotitle: "Browser Ephemeral VM"
description: "Fuel-metered WebAssembly VM running inside a Dedicated Worker with binary OPFS checkpoints, exact byte-level rollback, live micro-WAT compilation, 1–32 MiB scaling tests, and host-stall termination checks."
date: 2026-12-01T09:03:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "1. Execution Containment & Browser Security"
why: "When a web app runs generated code or untrusted scripts directly inside a browser tab, two things go wrong: an infinite loop can freeze the page, and killing a crashed script leaves half-edited data behind. JavaScript has no built-in instruction counter or byte-exact memory snapshot. This lab runs code inside a step-budgeted [WebAssembly](https://developer.mozilla.org/en-US/docs/WebAssembly) linear memory page in a [Dedicated Worker](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API) and tests binary [OPFS](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) checkpoints for deterministic halts and instant rollback."
enables: "Throwaway in-tab sandboxes for user formulas, generated data transforms, and speculative local agent runs—checkpointing state before execution, halting runaway loops in under a millisecond, and rolling partial writes cleanly back without booting remote containers."
how_it_works:
  - "Click **1. Checkpoint & Run 200 Steps** to save a clean `vm-ckpt-*.bin` snapshot in OPFS, execute 200 writes inside the WebAssembly Worker, and highlight the 200 changed bytes in the **256-Byte Linear Memory Window**."
  - "Click **2. Trigger Fuel Trap (500 / 50)** to run 500 writes with only 50 units of fuel, confirming the VM halts at step 50 via `WebAssembly.RuntimeError`."
  - "Click **3. Rollback from OPFS** to restore the pre-trap binary snapshot and confirm the **Active Checkpoint Delta** returns to `0 bytes` with a matching SHA-256 hash."
  - "Edit and run custom bytecode in **Editable Guest Bytecode / Micro-WAT Program**, then run the **Where This Breaks Down** section to benchmark 1–32 MiB OPFS snapshots and compare cooperative fuel traps against a blocking host-import stall killed with `worker.terminate()`."
inspiration_posts:
  - title: "wat the heck: why ship javascript when nobody reads the code?"
    href: "/wat-the-heck/"
  - title: "the browser is the sandbox"
    href: "/the-browser-is-the-sandbox/"
hypothesis:
  claim: "Fuel-metered `.wasm` linear memory paired with binary OPFS checkpoints provides sub-millisecond deterministic halt and byte-exact rollback for untrusted compute scripts inside a standard browser tab."
  confirm_signal: "Runaway loops trap via `WebAssembly.RuntimeError` at the exact fuel limit, and rolling back to a pre-run OPFS checkpoint leaves zero residual mutated bytes in the hex diff."
  falsify_signal: "Checkpoint serialization to OPFS scales linearly across 1–32 MiB linear memories, and blocking host-import callbacks stall the kernel before the next fuel decrement unless preempted by `worker.terminate()`."
glossary:
  - term: "WebAssembly linear memory"
    summary: "A contiguous, resizable byte buffer (in 64 KiB pages) used as a WebAssembly module's entire RAM, making checkpoints a single raw binary copy."
    href: "https://developer.mozilla.org/en-US/docs/WebAssembly/JavaScript_interface/Memory"
  - term: "Fuel metering & RuntimeError trap"
    summary: "A counter decremented inside compiled guest loops that executes WebAssembly's `unreachable` instruction when budget hits zero, halting execution cleanly."
    href: "https://developer.mozilla.org/en-US/docs/WebAssembly/JavaScript_interface/RuntimeError"
  - term: "OPFS & SyncAccessHandle"
    summary: "The browser's Origin Private File System, letting Dedicated Workers read and write binary checkpoint files (`vm-ckpt-*.bin`) synchronously at near-native speed."
    href: "https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system"
  - term: "Dedicated Worker & worker.terminate()"
    summary: "A background thread that keeps the UI responsive and can be killed immediately from the main thread if a blocking host call stalls before the next fuel check."
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Worker/terminate"
  - term: "WAT (WebAssembly Text Format)"
    summary: "A readable instruction syntax compiled here directly into binary `.wasm` modules in JavaScript without dynamic JavaScript evaluation."
    href: "https://developer.mozilla.org/en-US/docs/WebAssembly/Guides/Understanding_the_text_format"
open_questions:
  - "How large can WASM linear memory checkpoints grow before incremental page hashing beats full `.bin` snapshots in OPFS?"
  - "How should capability-gated host imports expose DOM or OPFS slices without leaking host heap state?"
iterations:
  - date: "2026-12-01"
    summary: "Shipped fuel-metered `.wasm` Dedicated Worker kernel, OPFS checkpoint snapshots, hex diff view, and top-of-page setup code."
  - date: "2026-12-01"
    summary: "Moved the fuel-metered Wasm VM workbench above the setup blueprint for 700px embeds, added CSP-safe DOM syntax highlighting for WAT/hex-diff/wire views, and tightened Worker CSP with `no-cache` static asset routing (15 passing checks)."
  - date: "2026-12-02"
    summary: "Added serialized Worker request queue, 1–32 MiB OPFS checkpoint memory scaling bench, blocking host-import stall vs. `Worker.terminate()` comparison, live micro-WAT compilation, dark mode, `?embed=1` height bridge, and responsive `@container` diagrams."
related_labs:
  - title: "live .wat-to-.wasm compiler & equivalence gate"
    href: "/labs/local-compute/zero-js-wat-web/"
    note: "Compiles raw `.wat` source that could run inside this metered VM."
  - title: "slice capability mesh"
    href: "/labs/browser-containment/slice-capability-mesh/"
    note: "Brokers scoped OPFS handles that ephemeral Wasm tasks read."
live_url: "https://browser-ephemeral-vm.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/browser-ephemeral-vm"
embed_height: 740
primitives:
  - "WebAssembly.Memory"
  - "Fuel Metering"
  - "OPFS Snapshots"
  - "Dedicated Worker"
  - "Micro-WAT Compiler"
graduated_post: ""
---

## Under the hood

[Browser Ephemeral VM](https://browser-ephemeral-vm.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/browser-ephemeral-vm)) runs a generated 1-page (64 KiB) fuel-metered `.wasm` module inside a serialized Dedicated Worker (`public/vm-worker.js`) so concurrent UI actions never race on [OPFS](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) file locks.

Inside the Worker, `buildFuelWasmModule()` emits valid WebAssembly bytecode whose `run_steps(steps, fuelLimit, offset)` loop decrements fuel before every byte write and executes `unreachable` (`WebAssembly.RuntimeError`) at zero. Checkpoints write raw linear memory dumps (`vm-ckpt-*.bin`) via `FileSystemSyncAccessHandle` (falling back automatically to an in-Worker `Map` inside storage-restricted third-party iframes), hash every state with SHA-256, and compute exact byte-level hex diffs. The workbench also compiles editable micro-WAT programs live against the same imported `env.memory`, benchmarks full snapshot vs. 64 KiB dirty-page writes from 1 MiB to 32 MiB, and compares cooperative fuel trapping against a synchronous `env.host_tick()` stall that requires `worker.terminate()` plus a cold Worker respawn.
