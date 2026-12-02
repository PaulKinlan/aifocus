---
title: "evidence distiller & eval harness"
seotitle: "Evidence Distiller & Eval Harness"
description: "6-defect seeded 360px browser playground paired with a <= 4 KB structured evidence distiller (DOM, computed styles, geometry clipping, WCAG 2.1 contrast, lifecycle faults) and isolated edge rubric grading (strong/survives/hollow/baseline/unmet)."
date: 2026-12-02T09:06:00Z
weight: 50
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "8. Crawler Visibility, Model Cutoffs & Quality Evals"
why: "Passing raw multi-megabyte DOM dumps or brittle CSS-selector scripts into LLM quality audits either overflows context budgets or rewards cosmetic hacks that hide failures instead of fixing them. Distilling real browser state—geometry clipping, WCAG 2.1 contrast ratios, accessible names, storage errors, and `pagehide` persistence—into a strictly bounded `<= 4,096 B` structured packet lets an isolated rubric distinguish genuine fixes from hollow workarounds."
inspiration_posts:
  - title: "how might a modern lighthouse work with large language models?"
    href: "/how-might-a-modern-lighthouse-work-with-llms/"
  - title: "please mind the model gap"
    href: "/please-mind-the-model-gap/"
hypothesis:
  claim: "Distilling live browser telemetry (DOM serialization, computed styles, geometry clipping, WCAG 2.1 contrast ratios, accessible names, network/storage errors, and lifecycle persistence) into a strictly bounded `<= 4,096 B` structured evidence packet enables isolated declarative outcome scoring (`strong`, `survives`, `hollow`, `baseline`, `unmet`) without hardcoded CSS-selector audit rules."
  confirm_signal: "Live measurements on the mounted 360px 6-defect playground iframe (`/playground/app`) compress raw snapshots by `> 95%` under `4,096 B` while separating genuine fixes (`strong`) from cosmetic/silent-swallow cheats (`hollow`) and unpatched defects (`baseline`), and `/api/evaluate` rejects oversized raw payloads with `413 PACKET_BUDGET_EXCEEDED`."
  falsify_signal: "Over-compressing packets (`<= 512 B` mode) discards geometry clipping, computed visibility, and read-back verification fields (causing `unmet` blind spots), and regressive patches that hide UI controls at baseline surface immediately as `unmet` regressions."
open_questions:
  - "Which telemetry fields give the highest signal-per-byte ratio when grading multi-step user journeys under a 4 KB cap?"
  - "How well does a hidden behavior-under-fault rubric generalize across arbitrary third-party web apps without per-site selector maintenance?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed 360px 6-defect seeded playground (`/playground/app` with per-defect `baseline`, `real`, `hollow`, and `regressive` toggles), `<= 4,096 B` structured browser evidence distiller (`public/lib/distiller.js`) with `<= 512 B` over-compression falsifier, and edge rubric evaluator (`POST /api/evaluate`) grading `strong`/`survives`/`hollow`/`baseline`/`unmet`."
related_labs:
  - title: "self-observing web fault bundler"
    href: "/labs/platform-observability/self-observing-web/"
    note: "Captures live LoAF, CLS, fetch, and CSP faults inside a bounded ring buffer."
  - title: "crawler ssr vs. spa visibility"
    href: "/labs/platform-observability/crawler-ssr-vs-spa-visibility/"
    note: "Audits raw non-JS HTML visibility prior to browser execution."
live_url: "https://evidence-distiller-eval-harness.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/evidence-distiller-eval-harness"
embed_height: 780
primitives:
  - "Structured Evidence Distiller (<= 4 KB)"
  - "Computed Style & Geometry Clipping Probes"
  - "WCAG 2.1 Contrast Evaluator"
  - "Behavior-Under-Fault Rubric Scorer"
  - "pagehide / QuotaExceededError Fault Injection"
graduated_post: ""
---

## What this lab tests

[Evidence Distiller & Eval Harness](https://evidence-distiller-eval-harness.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/evidence-distiller-eval-harness)) mounts a sandboxed 360px target app (`/playground/app`) seeded with 6 realistic web defects:

1. Offline feed blindness
2. FOIT invisible text
3. Blocked third-party script crash
4. `QuotaExceededError` storage crash
5. `pagehide` / `visibilitychange` unsaved draft loss
6. 360px horizontal overflow + failing WCAG AA contrast + unlabeled icon button

Each defect can be switched live between `baseline`, `real`, `hollow` (cosmetic or error-swallowing cheat), and `regressive` modes. `public/lib/distiller.js` compresses DOM, geometry clipping, contrast ratios, accessible names, and fault outcomes into a `<= 4,096 B` JSON packet (with a `<= 512 B` over-compression falsifier), and `POST /api/evaluate` rejects un-distilled payloads (`413 PACKET_BUDGET_EXCEEDED`) while grading distilled packets into `strong`, `survives`, `hollow`, `baseline`, or `unmet`.
