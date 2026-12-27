# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- Web developers and browser/platform engineers evaluating how AI changes the web platform and development workflows.
- Technical leaders and DevRel / product teams tracking empirical shifts across AI and the web.
- AI coding agents acting on a reader's behalf (via `Accept: text/markdown`, WebMCP tools, and the Fabric protocol).

## Product Purpose

`aifoc.us` ("AI Focus") is simultaneously a research-backed editorial publication and a living web/agent-interoperability testbed. It examines how AI is changing the medium of the web and web development through long-form essays, empirical longitudinal data (`/stats/`, `/browser-changes/`), interactive labs and demos, and working protocol implementations (Fabric, WebMCP, passkeys, ActivityPub, and Markdown content negotiation).

## Positioning

Combines primary-source technical essays with live, inspectable web experiments, real collected longitudinal datasets, and an agent-accessible HTTP protocol surface (`/_fabric`, `Accept: text/markdown`, WebMCP) where readers and their agents can read, discuss, and propose edits directly.

## Operating Context

- Deployed on Cloudflare Pages (`hugo --minify` plus Pages Functions, D1, R2, Workers AI, Browser Run, and the companion Email Worker `workers/mailer`).
- Readers arrive via search, social (Bluesky, Mastodon/ActivityPub), RSS, Buttondown newsletter, or through coding agents invoking `/_fabric` or `Accept: text/markdown`.
- Site owner (Paul Kinlan) moderates comments, Fabric inbox threads, and pull requests behind Cloudflare Access at `/admin/*` and via scoped agent tokens (`/_fabric/admin/*`, `/_fabric/admin/mcp`).

## Capabilities and Constraints

- Zero account required to read essays, run interactive labs/tools, or have an agent message `/_fabric/inbox` or submit `/_fabric/pull-requests`.
- Reader accounts are strictly opt-in (GitHub, Bluesky, X, or WebAuthn passkeys) with hard-delete account erasure (`DELETE /api/account`).
- No paywalls, ads, or growth-hack popups.
- Plain, direct, technically precise editorial voice with zero AI hype or anthropomorphism (per `AGENTS.md`).
- No server-side execution of untrusted PR code; static-first publishing with strict CSP and explicit human review before merging to `main`.
- All metrics and claims must trace to real collected data (`tools/stats/`, `static/data/*.csv`, `data/stats.json`) or primary sources — never fabricated benchmarks, testimonials, or numbers.

## Brand Commitments

- Name: **AI Focus** (`aifoc.us`), authored primarily by Paul Kinlan (with guest/co-authors such as Andre Cipriani Bandarra).
- Voice: direct, technical, evidence-grounded, non-anthropomorphic (detailed in `AGENTS.md`).
- Distribution surfaces: web, RSS (`/index.xml`, `/labs/index.xml`, `/browser-changes/index.xml`, `/stats/index.xml`), ActivityPub (`@blog@aifoc.us`), Bluesky (`@aifoc.us`), and Buttondown newsletter (`newsletter.aifoc.us`).

## Evidence on Hand

- Essays, tutorials, and interactive labs under `content/posts/`, `content/tutorials/`, `content/labs/`, and `static/`.
- Empirical longitudinal datasets and collectors in `tools/stats/`, `static/data/*.csv`, `data/stats.json`, `data/stats_web.json`, and `data/browserchanges/`.
- Live protocol surfaces: `/_fabric`, `/stats/_fabric`, `/browser-changes/_fabric`, `/_fabric/code`, `/account/`, `/search/`, `/ask/`, and `/follow/`.
- Absences future work must not fabricate: no paid tiers, no user testimonials, no uncollected benchmark numbers, and no third-party customer logos.

## Product Principles

1. **Editorial depth and live proof carry equal weight** — essays and interactive labs/protocols reinforce each other rather than competing.
2. **Zero-friction open access first** — reading, running labs, and agent interaction work without creating an account; accounts and agent pairing are opt-in and hard-deletable.
3. **Primary sources and empirical evidence only** — every statistic, claim, and demo behavior is grounded in real collected data or inspectable code.
4. **Plain technical voice** — describe concrete mechanisms and observable behavior without marketing fog or anthropomorphizing AI systems.
5. **Safe-by-default extensibility** — open to readers and agents for inspection and proposed edits while strictly isolating untrusted input from production state.

## Accessibility & Inclusion

No additional product-specific compliance standard beyond existing repository gates (`tests/control-contrast.test.mjs` WCAG 1.4.11 3:1 control boundaries, `tests/form-labels.test.mjs`, `tests/ui-layout-guard.test.mjs`, light/dark scheme parity, and `prefers-reduced-motion` support).
