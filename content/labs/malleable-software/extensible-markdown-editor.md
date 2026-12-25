---
title: "extensible web apps: markdown editor"
seotitle: "Markdown Editor — Extensible Web Apps Demo"
description: "A full Markdown authoring tool for site folders (such as Hugo) where word count, readability, SEO, style rules, link checking, outline, snippets, and writing assistance are independent plugins."
date: 2026-12-25T20:16:00Z
weight: 80
draft: false
authors:
  - paulkinlan
lab_status: "iterating"
layer: "11. Malleable Software & Extensible Web Apps"
why: "Publishing workflows often force a choice between a plain textarea and a monolithic CMS packed with unwanted panels. Modeling an editor as a minimal core (`posts` + `<ui-editor>`) with hook-driven panels tests whether real writing software can be assembled entirely from swappable plugins—and suggests a direct authoring path for Hugo blogs like `aifoc.us`."
enables: "Composing an editor from independent quality checks (SEO, readability, link checker, style guide, outline, tag suggester) plus `writer.agent.md` issuing edits through declared commands instead of raw buffer mutation."
how_it_works:
  - "Open or edit a draft inside the embedded `<ui-editor>` component."
  - "Watch side panels (word count, readability, SEO, style guide, outline) recompute from `posts:*` hooks without importing the editor module."
  - "Open **Customize** to disable individual checks or inspect which permissions each plugin holds over the `document` service."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "A hook-driven document service paired with `<ui-editor>` can host a practical multi-panel Markdown authoring environment where every linter, outline, and writing assistant is an isolated, removable plugin."
  confirm_signal: "Typing updates hook-driven panels cleanly, individual plugins toggle off without breaking editing, and the entire post workflow operates without a custom monolithic build step."
  falsify_signal: "High-frequency keystroke events routed across many plugin workers create noticeable input lag or stale diagnostic positions on long drafts."
glossary:
  - term: "Extensible Web Apps — Markdown Editor Guide"
    href: "https://extensibleweb.app/docs/guide/markdown-editor"
    summary: "Architecture overview of `posts`, `<ui-editor>`, `folder`, and `document` services inside the Markdown editor demo."
  - term: "File System Access API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/File_System_API"
    summary: "Browser API supporting local site-folder authoring without uploading drafts to a central server."
  - term: "Extensible Web Apps"
    href: "https://extensibleweb.app/"
    summary: "Host platform isolating editor plugins inside capability-gated Web Workers."
open_questions:
  - "Could this editor connect directly to `aifoc.us` draft folders or Fabric's `/api/suggest` + `/_fabric/pull-requests` endpoints for live reviewable edits?"
  - "How should concurrent edits from `writer.agent.md` and human keystrokes resolve conflicts cleanly?"
iterations:
  - date: "2026-12-25"
    summary: "Added live embedded Markdown Editor demo from `extensibleweb.app/demos/markdown-editor/` to `/labs/malleable-software/`."
related_labs:
  - title: "fabric protocol lab"
    href: "/labs/malleable-software/fabric-protocol-lab/"
    note: "Shows Steve Krouse's live WYSIWYG CMS + `/api/suggest` alternative built on server-side Durable Objects."
  - title: "extensible web apps: kernel debugger"
    href: "/labs/malleable-software/extensible-debugger/"
    note: "Traces every `posts:*` hook event fired while editing."
live_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/markdown-editor/"
repo_url: "https://github.com/PaulKinlan/ExtensibleWebApps"
embed_height: 720
primitives:
  - "<ui-editor> Custom Element"
  - "folder & document Services"
  - "posts:* Hook Pipeline"
  - "Command-Driven Agent Editing"
graduated_post: ""
---

## What this app demonstrates

The Markdown Editor (`demos/markdown-editor/`) was used to finish drafting the [extensible web apps](/extensible-web-apps/) essay itself. It replaces a monolithic CMS with small, replaceable worker plugins for readability, SEO, links, outlines, snippets, and tags. Hosted via `fabric-ewa` with Fabric source and PRs at [`/demos/markdown-editor/_fabric`](https://fabric-ewa.kinlan-test.workers.dev/demos/markdown-editor/_fabric) and an in-browser editor at [Edit via Fabric](https://fabric-ewa.kinlan-test.workers.dev/?inspect=markdown-editor). (Note: `showDirectoryPicker` is restricted inside cross-origin iframes, so open full-screen to edit local folders.)
