---
title: "content negotiation, signed citations & attribution"
seotitle: "Content Negotiation, Signed Citations & Attribution — Labs"
description: "Four protocol labs testing compact Markdown responses from one URL, cryptographic proof for quoted passages, honest referral attribution receipts, and signed crawler identity with AI preference rules."
date: 2026-12-01T10:05:00Z
track_order: 5
layer: "4. Network Stack, Content Negotiation & Protocols"
---

Automated crawlers and AI answer engines currently parse bloated HTML navigation chrome, quote text without cryptographic proof, bypass preference files, and sever referral links back to publishers.

These four labs test open HTTP primitives that fix those gaps directly at the network layer: [RFC 9110 `Accept` content negotiation](https://www.rfc-editor.org/rfc/rfc9110#section-12.5.1) for clean Markdown/JSON-LD payloads, [RFC 9421](https://www.rfc-editor.org/rfc/rfc9421) Ed25519 signatures for verifiable quotes and [IETF Web Bot Auth](https://datatracker.ietf.org/wg/webbotauth/about/), [IETF `aipref`](https://datatracker.ietf.org/wg/aipref/about/) usage conflict resolution, and signed referral receipts measured against dark-traffic copy-paste loss.
