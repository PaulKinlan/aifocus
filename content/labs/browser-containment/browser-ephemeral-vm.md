---
title: "browser ephemeral vm"
seotitle: "Browser Ephemeral VM"
description: "Dedicated Worker running a serialized fuel-metered Wasm kernel with 1–32 MiB memory scaling, host-import stall vs. Worker.terminate() comparisons, live micro-WAT compilation, byte-level hex diffs, and OPFS checkpoint rollback."
date: 2026-12-01T09:03:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "1. Execution Containment & Browser Security"
why: "When an application runs generated code or untrusted scripts inside the browser, two things go wrong: an infinite loop can lock up the tab forever, and killing a crashed script leaves half-mutated data behind. This lab tests how to run code inside a strict step budget (\"fuel\") and roll memory cleanly back to a known snapshot instead of restarting a full server container."
inspiration_posts:
  - title: "wat the heck: why ship javascript when nobody reads the code?"
    href: "/wat-the-heck/"
  - title: "the browser is the sandbox"
    href: "/the-browser-is-the-sandbox/"
hypothesis:
  claim: "Fuel-metered `.wasm` linear memory paired with binary OPFS checkpoints provides sub-millisecond deterministic halt and byte-exact rollback for untrusted compute scripts inside a standard browser tab."
  confirm_signal: "Runaway loops trap via `WebAssembly.RuntimeError` at the exact fuel limit, and rolling back to a pre-run OPFS checkpoint leaves zero residual mutated bytes in the hex diff."
  falsify_signal: "Checkpoint serialization to OPFS scales linearly across 1–32 MiB linear memories, and blocking host-import callbacks stall the kernel before the next fuel decrement unless preempted by `Worker.terminate()`."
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

## What this lab tests

[Browser Ephemeral VM](https://browser-ephemeral-vm.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/browser-ephemeral-vm)) runs a fuel-metered linear-memory `.wasm` binary inside a serialized Dedicated Worker queue backed by [OPFS](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) binary checkpoints (`vm-ckpt-*.bin`). It aborts runaway loops deterministically via `WebAssembly.RuntimeError` on step-budget exhaustion, compiles editable micro-WAT programs live, benchmarks checkpoint serialization across 1–32 MiB memories, compares cooperative fuel trapping against a blocking host-import stall that requires `Worker.terminate()`, and computes exact byte-level hex diffs and rollbacks.
