---
title: "browser-delivered vms & container fabrics"
seotitle: "Browser-Delivered VMs & Container Fabrics — Labs"
description: "Booting real Linux 7.x kernels in browser WebAssembly Workers to power custom Web UIs, MessagePort container meshes, voice-launched runtime mini-apps, and sandboxed coding agent harnesses."
date: 2026-12-02T14:00:00Z
track_order: 10
layer: "10. Browser-Delivered VMs & Container Fabrics"
---

Precompiled WebAssembly modules force every library and tool to be rewritten for `wasm32` / WASI and stripped of POSIX assumptions like `fork`, `mmap`, and shell pipelines. Compiling a real Linux kernel to WebAssembly—as [Unkernel](https://unkernel.dev/) ([`pithings/unkernel`](https://github.com/pithings/unkernel)) does using Linux 7.x and [JSPI (`WebAssembly.Suspending`)](https://github.com/WebAssembly/js-promise-integration)—turns the web URL into a delivery mechanism for full virtual machines with zero server compute.

If the operating system kernel runs silently inside a browser Dedicated Worker, you do not have to stop at an `xterm.js` terminal window. These four experiments test what becomes possible when browser-delivered Linux VMs sit underneath modern web platform primitives: reactive custom UIs driven over [WebMCP](https://github.com/webmachinelearning/webmcp), isolated container-to-container [`MessagePort`](https://html.spec.whatwg.org/multipage/web-messaging.html#message-ports) pipes, runtime-generated voice mini-apps running in opaque sandbox iframes (inspired by [`voicebox`](https://github.com/PaulKinlan/voicebox)), and sandboxed minimalist coding agents like [`pi`](https://pi.dev/) executing shell commands with zero host API keys.
