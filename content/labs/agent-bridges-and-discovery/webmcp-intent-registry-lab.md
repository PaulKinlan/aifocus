---
title: "webmcp intent registry lab"
seotitle: "WebMCP Intent Registry Lab"
description: "Browser-native Okapi BM25 cross-site WebMCP tool registry (8 origins, 24 tools), 11-query Recall@1/Recall@3/MRR eval suite, dynamic vs. eager tools/list token budget comparator (2–60 sites), WebCrypto SHA-256 schema rug-pull diff gate, and Chrome text-listing parser fragility probe."
date: 2026-12-02T09:12:00Z
weight: 50
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "9. Agent Discovery, Auth & Protocol Bridges"
why: "When a browser connects an agent to dozens of WebMCP-enabled websites simultaneously, dumping every `tools/list` schema eagerly into the prompt explodes context token budgets, while discovering tools dynamically raises two failure modes: lexical search misses when user phrasing diverges from tool names, and post-discovery 'rug-pull' mutations where a site alters a tool's description or enum bounds before invocation. This lab measures BM25 retrieval recall, token-budget scaling, schema-hash pinning, and parser fragility live in the browser."
inspiration_posts:
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
  - title: "I think i've got it - Web Intents"
    href: "/i-think-ive-got-it-web-intents/"
  - title: "ai agents make mashups worth revisiting"
    href: "/ai-powered-site-mashups/"
hypothesis:
  claim: "Pairing a field-weighted browser-native Okapi BM25 tool registry (`--stable` dynamic retrieval) with canonical WebCrypto SHA-256 schema-hash pinning bounds `tools/list` context-window growth across 2–60 sites and fails closed (`409 SCHEMA_DRIFT`) on post-discovery schema rug-pulls."
  confirm_signal: "Dynamic retrieval keeps `tools/list` token overhead flat as connected sites scale from 2 to 60 compared with eager `tools/list_changed` catalogs; the 11-query eval suite quantifies `Recall@1`, `Recall@3`, and `MRR` across 8 origins (24 tools); and the Pinned Schema-Hash Diff Gate aborts mutated descriptions, widened enums, and injected parameters with `409 SCHEMA_DRIFT` where Unguarded Name-Only Dispatch executes (`200 OK`)."
  falsify_signal: "Disabling curated synonyms exposes pure lexical BM25 failure (`\"book an overnight sleeper\"` missing `reserve_cabin`), and `GET /api/parser-fragility` reproduces delimiter truncation in `parseChromeWebmcpListing()` when a tool description embeds `\", inputSchema=`."
open_questions:
  - "How small can a hybrid lexical + local embedding reranker stay inside a browser Worker to eliminate synonym-less BM25 misses without hurting latency?"
  - "Should browsers pin WebMCP tool schema digests per user consent grant automatically inside `navigator.modelContext`?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed Cloudflare Worker + browser-native Okapi BM25 WebMCP registry across 8 publisher origins (24 tools), 11-query `Recall@1`/`Recall@3`/`MRR` eval suite, 2–60 site dynamic vs. eager token-budget comparator, WebCrypto SHA-256 Schema Rug-Pull Diff Gate (`409 SCHEMA_DRIFT`), and `GET /api/parser-fragility` delimiter-truncation reproducer."
related_labs:
  - title: "messageport intent & acp bridge"
    href: "/labs/agent-bridges-and-discovery/messageport-intent-acp-bridge/"
    note: "Hands off a single attenuated tool over `MessagePort` once an intent is selected."
  - title: "canonical multimodal ui"
    href: "/labs/hypermedia-and-islands/canonical-multimodal-ui/"
    note: "Generates aligned human HTML forms and WebMCP tool schemas from one canonical definition."
  - title: "acp context firewall lab"
    href: "/labs/agent-bridges-and-discovery/acp-context-firewall-lab/"
    note: "Enforces closed-enum WebMCP JSON Schema locks against tool-argument exfiltration."
live_url: "https://webmcp-intent-registry-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/webmcp-intent-registry-lab"
embed_height: 780
primitives:
  - "WebMCP (navigator.modelContext)"
  - "Okapi BM25 Field-Weighted Search"
  - "Canonical SHA-256 Schema Pinning (409 SCHEMA_DRIFT)"
  - "Token Budget Comparator"
  - "Parser Fragility Probe"
graduated_post: ""
---

## What this lab tests

[WebMCP Intent Registry Lab](https://webmcp-intent-registry-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/webmcp-intent-registry-lab)) evaluates five mechanics of cross-site [WebMCP](https://webmachinelearning.github.io/webmcp/) tool discovery:

1. **Browser-Native Okapi BM25 Search** — Indexes 8 simulated WebMCP publisher origins (24 tools across flights, calendar, code review, expenses, maps, bookmarks, inventory, and healthcare triage) using field weights matching `webmcp-relay`'s SQLite FTS5 model (`toolName: 8, siteTitle: 6, description: 4, origin: 1, inputSchemaKeys: 1, synonyms: 3`).
2. **11-Query Evaluation Suite** — Computes `Recall@1`, `Recall@3`, and `MRR` live and exposes lexical mismatch failures (such as `"book an overnight sleeper"` missing `reserve_cabin` when synonyms are toggled off).
3. **Dynamic (`--stable`) vs. Eager (`tools/list_changed`) Token Comparator** — Measures exact serialized `tools/list` JSON token cost (`Math.ceil(chars / 4)`) from 2 to 60 connected sites.
4. **Schema Rug-Pull Diff Gate** — Hashes canonical sorted JSON tool contracts with `crypto.subtle.digest("SHA-256", ...)` to pit **Unguarded Name-Only Dispatch** (`200 OK` on mutated descriptions, widened enums, or injected parameters) against **Pinned Schema-Hash Diff Gate** (`409 SCHEMA_DRIFT` with field-by-field diff).
5. **Chrome Text-Listing Parser Fragility (`GET /api/parser-fragility`)** — Reproduces delimiter truncation in `parseChromeWebmcpListing()` when a tool description embeds `", inputSchema=`.
