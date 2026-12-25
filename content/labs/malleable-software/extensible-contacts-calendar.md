---
title: "extensible web apps: contacts & calendar"
seotitle: "Contacts & Cross-App Calendar — Extensible Web Apps Demo"
description: "Two independent web apps—Contacts and Calendar—sharing collection state live through a browser SharedWorker kernel so birthdays added in one app appear immediately inside the other."
date: 2026-12-25T20:13:00Z
weight: 50
draft: false
authors:
  - paulkinlan
lab_status: "iterating"
layer: "11. Malleable Software & Extensible Web Apps"
why: "Web applications typically isolate data per app behind separate APIs, forcing users to export CSV files or wire webhooks just to see a contact's birthday on a calendar. Sharing a kernel over `SharedWorker` and `MessageChannel` tests whether separate apps on the same origin can subscribe to each other's typed collections with explicit read grants."
enables: "Cross-app live composition (Contacts writing `contacts`, Calendar reading `contacts` via `data:read:contacts`) plus safe third-party imports (`vcard-import`) gated behind human-in-the-loop review cards."
how_it_works:
  - "Add a person in the embedded **Contacts** app with a birthday in the next 14 days."
  - "Open the paired **Calendar** app in a second tab or via the link above and observe the birthday appear in the **Next two weeks** agenda without a reload."
  - "Try the `vcard-import` workflow or add a custom plugin through **Customize** (such as a contact headcount badge declaring `places: { count: { at: \"header h1\", put: \"after\" } }`)."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "Routing cross-app data access through a single `SharedWorker` kernel enforcing manifest-declared `data:read:<collection>` permissions lets separate apps compose live data streams while preventing ungranted writes."
  confirm_signal: "Changes made in Contacts propagate to Calendar across tabs immediately, and plugins requesting `data:write:contacts` without owning the collection trigger a review card before mutating state."
  falsify_signal: "Storage partitioning inside cross-origin iframes splits the `SharedWorker` context from top-level tabs, and browsers without `SharedWorker` support require falling back to a dedicated worker per tab."
glossary:
  - term: "SharedWorker API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SharedWorker"
    summary: "Single background worker shared across same-origin tabs and iframes, hosting the Extensible Web Apps kernel."
  - term: "MessageChannel API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/MessageChannel"
    summary: "Two-port communication channel connecting each plugin worker, the kernel, and the page host without shared globals."
  - term: "Extensible Web Apps"
    href: "https://extensibleweb.app/"
    summary: "Platform where apps and user plugins communicate exclusively through manifest-checked messages."
open_questions:
  - "How should two different origins share read-only collection subscriptions cleanly (via WebMCP, Spaces, or Fabric data feeds)?"
  - "What schema versioning contract prevents a Contacts upgrade from breaking Calendar's agenda reader?"
iterations:
  - date: "2026-12-25"
    summary: "Added live embedded Contacts demo paired with Calendar link from `extensibleweb.app` to `/labs/malleable-software/`."
related_labs:
  - title: "extensible web apps: markdown agents"
    href: "/labs/malleable-software/extensible-librarian/"
    note: "Extends the same shared collection hooks to declarative `.agent.md` agents."
  - title: "extensible web apps: slotless places & trust marks"
    href: "/labs/malleable-software/extensible-invoice/"
    note: "Shows user plugins attaching UI to apps that expose no `<slot>` elements."
live_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/contacts/"
demo_app_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/calendar/"
demo_app_label: "Open paired Calendar app"
repo_url: "https://github.com/PaulKinlan/ExtensibleWebApps"
embed_height: 640
primitives:
  - "SharedWorker Kernel"
  - "Cross-App Collection Reads"
  - "vCard Review Cards"
  - "Manifest Permission Gate"
graduated_post: ""
---

## What this app demonstrates

Contacts (`demos/contacts/`) owns the `contacts` collection and exposes live search and a reviewed vCard importer. Calendar (`demos/calendar/`) links `agenda.js`, which declares `data:read:contacts` so birthdays propagate across open frames via the shared kernel. Both apps run from `fabric-ewa`'s Fabric `Boot` SQLite store on the same origin (source and PRs at [`/demos/contacts/_fabric`](https://fabric-ewa.kinlan-test.workers.dev/demos/contacts/_fabric) and [`/demos/calendar/_fabric`](https://fabric-ewa.kinlan-test.workers.dev/demos/calendar/_fabric); [Edit Contacts via Fabric](https://fabric-ewa.kinlan-test.workers.dev/?inspect=contacts)), so embedding Calendar below lets cross-app `SharedWorker` sync operate live inside this page.

{{< demo src="https://fabric-ewa.kinlan-test.workers.dev/demos/calendar/?embed=1" title="Calendar (paired same-origin demo)" height="560" caption="Add a birthday in Contacts above and watch it appear here over the shared worker kernel on the same origin." >}}
