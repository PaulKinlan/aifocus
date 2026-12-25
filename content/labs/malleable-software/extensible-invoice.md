---
title: "extensible web apps: slotless places & trust marks"
seotitle: "Invoice & Slotless Places — Extensible Web Apps Demo"
description: "An ordinary HTML invoice with zero plugin slots, demonstrating CSS-selector places plus author-controlled open, review, and locked region markers that bound what Customize plugins may modify."
date: 2026-12-25T20:14:00Z
weight: 60
draft: false
authors:
  - paulkinlan
lab_status: "iterating"
layer: "11. Malleable Software & Extensible Web Apps"
why: "Requiring every site author to pre-design named `<slot>` elements severely limits where end-user customization can happen. Conversely, unconstrained DOM patching breaks sensitive regions like payment totals or legal disclaimers. Invoice tests a middle contract: CSS-selector `places` governed by explicit `open`, `review`, and `locked` author marks."
enables: "Allowing visitors to extend slotless pages through **Customize** (`memo` renders immediately, `tip` prompts for confirmation, and `pay-later` stays blocked unless explicitly unlocked by the user)."
how_it_works:
  - "Open **Customize** inside the embedded **Invoice** page and inspect the sample plugins listed for this app."
  - "Install **memo** into the open area and confirm it attaches without any pre-existing `<slot>` element."
  - "Attempt **tip** to inspect the review prompt triggered by the author's `review` region marker."
  - "Attempt **pay-later** to confirm the `locked` region blocks modification until explicitly unlocked, and compare with the paired **Trip** demo (`demos/trip/`)."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "Pairing CSS-selector `places` with declarative `open`, `review`, and `locked` marks lets ordinary slotless HTML documents stay customizable while protecting high-trust UI regions from silent alteration."
  confirm_signal: "`memo` mounts cleanly via selector placement, `tip` pauses behind review approval, and `pay-later` refuses to alter locked invoice fields without explicit unlock."
  falsify_signal: "Fragile CSS selectors break silently when page markup changes, and users who repeatedly click through review prompts lose protection against unintended DOM replacement."
glossary:
  - term: "Extensible Web Apps — Places Guide"
    href: "https://extensibleweb.app/docs/guide/places"
    summary: "Specification for positioning plugin views relative to CSS selectors (`before`, `after`, `replace`, `hide`) on slotless pages."
  - term: "CSS Selectors Level 4"
    href: "https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_selectors"
    summary: "Standard selector syntax used by `places` manifests to anchor extensions without imperative DOM scripts."
  - term: "Origin & Clickjacking Defenses (frame-ancestors)"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Content-Security-Policy/frame-ancestors"
    summary: "CSP control ensuring review cards and unlock prompts cannot be visually spoofed by unauthorized framing sites."
open_questions:
  - "How should user plugins migrate cleanly when an upstream page refactors a selector referenced in `places`?"
  - "Should `locked` marks ever permit read-only annotations next to locked totals without allowing replacement?"
iterations:
  - date: "2026-12-25"
    summary: "Added live embedded Invoice demo paired with Trip link from `extensibleweb.app` to `/labs/malleable-software/`."
related_labs:
  - title: "extensible web apps: contacts & calendar"
    href: "/labs/malleable-software/extensible-contacts-calendar/"
    note: "Shows user plugins mounting into apps with shared data collections."
  - title: "fabric protocol lab"
    href: "/labs/malleable-software/fabric-protocol-lab/"
    note: "Handles cases where a reader proposes upstream HTML/CSS edits via `POST /_fabric/pull-requests`."
live_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/invoice/"
demo_app_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/trip/"
demo_app_label: "Open slotless Trip demo"
repo_url: "https://github.com/PaulKinlan/ExtensibleWebApps"
embed_height: 640
primitives:
  - "CSS-Selector Places"
  - "open / review / locked Marks"
  - "Slotless HTML Extensibility"
  - "Review Cards"
graduated_post: ""
---

## What this app demonstrates

Invoice (`demos/invoice/`) contains zero `<slot>` elements and zero default scripts beyond the platform host. Instead, its markup defines trust boundaries (`open`, `review`, `locked`). Combined with `demos/trip/` and `demos/menu/`, this shows how ordinary published documents become user-malleable without handing plugins unrestricted `document` access. Hosted via `fabric-ewa` with live Fabric source and PRs at [`/demos/invoice/_fabric`](https://fabric-ewa.kinlan-test.workers.dev/demos/invoice/_fabric) and [`/demos/trip/_fabric`](https://fabric-ewa.kinlan-test.workers.dev/demos/trip/_fabric), plus an in-browser editor at [Edit Invoice via Fabric](https://fabric-ewa.kinlan-test.workers.dev/?inspect=invoice).
