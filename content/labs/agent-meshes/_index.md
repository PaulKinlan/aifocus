---
title: "p2p sync, persistent surfaces & plugin shells"
seotitle: "P2P Sync, Persistent Surfaces & Plugin Shells — Labs"
description: "Three browser labs testing sandboxed UI plugins in Web Workers, floating cross-page assistants in Document Picture-in-Picture, and direct peer-to-peer CRDT sync over WebRTC."
date: 2026-12-01T10:07:00Z
track_order: 7
layer: "7. P2P Sync, Persistent Surfaces & Plugin Shells"
---

Many features that teams build as native apps, browser extensions, or central cloud backends can run on standard web APIs already shipping in browsers. The three labs in this track test those primitives under real platform constraints:

- **Sandboxed UI plugins** — running user-edited or model-generated widgets inside isolated [Web Workers](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API) and opaque sandboxed iframes that emit typed JSON slot patches instead of touching host cookies or DOM.
- **Persistent floating assistants** — keeping an always-on companion panel open across page navigations using the [Document Picture-in-Picture API](https://developer.mozilla.org/en-US/docs/Web/API/Document_Picture-in-Picture_API), the [Navigation API](https://developer.mozilla.org/en-US/docs/Web/API/Navigation_API), and [`BroadcastChannel`](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel) without packaging a browser extension.
- **Direct browser-to-browser state sync** — using a server only for the brief WebRTC handshake while syncing offline-capable CRDT task logs directly between tabs or peers over [`RTCDataChannel`](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel), [`IndexedDB`](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API), and [Web Locks](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API).
