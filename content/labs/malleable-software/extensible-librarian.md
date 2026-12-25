---
title: "extensible web apps: markdown agents"
seotitle: "Librarian & Security Guard Agents — Extensible Web Apps Demo"
description: "Declarative .agent.md Markdown files compiled into capability-gated Web Worker plugins—demonstrating a Librarian agent, a Bibliographer helper, an activity feed, and a paired Security Guard demo."
date: 2026-12-25T20:15:00Z
weight: 70
draft: false
authors:
  - paulkinlan
lab_status: "iterating"
layer: "11. Malleable Software & Extensible Web Apps"
why: "Shipping built-in AI features locks every user to the author's chosen prompt, vendor, and trust model. Treating an AI agent as a plain Markdown file with a capability manifest (`.agent.md`) lets users attach, audit, rate-limit, and swap agents using the exact same permission gate that governs UI plugins."
enables: "Bring-your-own-model automation (`anthropic`, `openai`, `gemini`, or local Ollama) where `librarian.agent.md` enriches missing book fields via review cards, calls `bibliographer.agent.md` over `bus:send`, and can be supervised by `security.agent.md` inspecting writes before commit."
how_it_works:
  - "Add a book title without an author or publication year in the **Librarian** reading list (requires configuring a model key in **Customize** to execute live LLM calls)."
  - "Inspect the generated `agent:wake` and `agent:toolResult` activity stream emitted because agents run as standard kernel plugins."
  - "Note that every write proposed by `librarian.agent.md` lands in a human review card because it lacks ownership of the `library` collection."
  - "Open the paired **Security Guard** demo (`demos/security/`) to see `security.agent.md` intercept writes and tool calls (blocking card-number-like strings and deletions)."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "Compiling `.agent.md` frontmatter (`permissions`, `on`, `limits`) directly into kernel-enforced tool registries and budgets isolates user-supplied agents identically to ordinary JavaScript plugins."
  confirm_signal: "Disallowed tools never appear in the model's tool schema, kernel counters cap `runs-per-hour` and `tokens-per-day`, and writes to unowned collections pause for review approval."
  falsify_signal: "Prompt-injection payloads stored inside collection records can still steer allowed tool arguments unless paired with narrow schemas, human review cards, or guard agents."
glossary:
  - term: "Extensible Web Apps — Agents Guide"
    href: "https://extensibleweb.app/docs/guide/agents"
    summary: "Documentation for `.agent.md` frontmatter manifests, triggers, token budgets, and `data:beforeWrite` guard agents."
  - term: "Extensible Web Apps — Librarian Source"
    href: "https://github.com/PaulKinlan/ExtensibleWebApps/blob/main/demos/librarian/librarian.agent.md"
    summary: "Complete Markdown definition of the Librarian agent, its `permissions`, `on` triggers, and `limits`."
  - term: "WebMCP & Outside Agents"
    href: "https://extensibleweb.app/docs/guide/outside-agents"
    summary: "Exposing the same manifest-gated plugin tools to external MCP clients and browser-native agents."
open_questions:
  - "Which guard checks belong deterministically in JSON Schema / JavaScript hooks versus a secondary `security.agent.md` model?"
  - "How should Fabric's unauthenticated `/_fabric/inbox` agent reuse `.agent.md` capability limits?"
iterations:
  - date: "2026-12-25"
    summary: "Added live embedded Librarian demo paired with Security Guard link from `extensibleweb.app` to `/labs/malleable-software/`."
related_labs:
  - title: "fabric protocol lab"
    href: "/labs/malleable-software/fabric-protocol-lab/"
    note: "Compares browser-resident `.agent.md` plugins with Fabric's server-side `/_fabric/inbox` agent."
  - title: "webmcp intent registry lab"
    href: "/labs/agent-bridges-and-discovery/webmcp-intent-registry-lab/"
    note: "Tests tool registration and discovery for browser-external agents."
live_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/librarian/"
demo_app_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/security/"
demo_app_label: "Open Security Guard demo"
repo_url: "https://github.com/PaulKinlan/ExtensibleWebApps"
embed_height: 660
primitives:
  - ".agent.md Frontmatter Manifests"
  - "Kernel Token & Rate Limits"
  - "bus:send Inter-Agent Messaging"
  - "data:beforeWrite Guard Hooks"
graduated_post: ""
---

## What this app demonstrates

Librarian (`demos/librarian/`) shows that AI behavior does not need to be baked into an app's source repository. Both `librarian.agent.md` and `bibliographer.agent.md` are linked with `<link rel="agent">` alongside standard `<link rel="plugin">` modules, and the LLM provider itself (`/std/llm/anthropic.js`) is a swappable plugin. Hosted via `fabric-ewa` with Fabric source and PRs at [`/demos/librarian/_fabric`](https://fabric-ewa.kinlan-test.workers.dev/demos/librarian/_fabric) and [`/demos/security/_fabric`](https://fabric-ewa.kinlan-test.workers.dev/demos/security/_fabric), plus an in-browser editor at [Edit Librarian via Fabric](https://fabric-ewa.kinlan-test.workers.dev/?inspect=librarian).
