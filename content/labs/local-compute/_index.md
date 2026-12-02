---
title: "local compute, .wat compilation & on-device inference"
seotitle: "Local Compute, .wat Compilation & On-Device Inference — Labs"
description: "Two browser compute labs testing live .wat-to-.wasm compilation with automated safety checks and real WebGPU, WebNN, Wasm, and Built-in AI speed breakevens against edge workers."
date: 2026-12-01T10:06:00Z
track_order: 6
layer: "5. Local Compute, Wasm & Zero-Framework UI"
---

Moving generated logic and lightweight inference into the visitor's browser tab can cut network latency and server cost—but only when runtime safety checks, cold shader or model warm-up, and host-boundary overhead are measured instead of guessed.

These two labs test both halves empirically: compiling [WebAssembly Text (`.wat`)](https://webassembly.github.io/spec/core/text/index.html) directly to binary `.wasm` behind a fail-closed equivalence gate, and racing [WebGPU](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API), [WebNN](https://www.w3.org/TR/webnn/), Chrome Built-in AI, and Wasm against a live Cloudflare Worker round-trip on your own hardware.
