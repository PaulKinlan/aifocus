---
title: "malleable accept studio: one url, a manga page, a podcast, or a zine"
seotitle: "Malleable Accept Studio: Faux HTTP Accept Media Types (comic/manga, deck/slides, audio/podcast)"
description: "Sends experimental Accept media types such as comic/manga, deck/slides, audio/podcast, study/flashcards, visual/zine, and code/spec-tree to one canonical URL, compares deterministic edge compilation with optional in-browser AI rewriting, and measures where RFC 9110 syntax, IANA registration, and cache cardinality diverge."
date: 2026-12-02T22:30:00Z
weight: 50
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "4. Network Stack, Content Negotiation & Protocols"
why: "A URL identifies a resource, not a file format, yet sites mint a new URL for every format (`/slides`, `/podcast.mp3`, `/print`). Content negotiation has carried an `Accept` header for thirty years, but servers rarely use it to change the mode of a document, so it is unclear how far one canonical URL can stretch before HTTP semantics, registries, or caches push back."
enables: "Requesting the same page as `comic/manga`, `deck/slides`, `audio/podcast`, `study/flashcards`, `visual/zine`, `code/spec-tree`, or any invented `type/subtype`, with honest headers that show which parts are valid RFC 9110 syntax, which are unregistered with IANA, and which multiply cache keys. A deterministic edge compile renders immediately; a browser-side model can then rewrite the text for comparison."
how_it_works:
  - "The stage loads with `Accept: comic/manga` on `/pages/hyper-content-negotiation`. Switch presets, or edit the header directly with parameters such as `comic/manga; reading=ltr; panels=4; tone=noir` and q-values such as `deck/slides;q=0.4, comic/manga`, then read `X-Accept-Params-Applied` and `X-Accept-Params-Ignored` in the wire inspector."
  - "Press **Download Comic SVG** (or `curl` with `?export=svg`) to get the same panels as `image/svg+xml`. The browser page and the SVG are drawn by one DOM-free scene-graph module, so both outputs match."
  - "Type a custom media type such as `theater/stage-play`, `cli/man-page`, or `recipe/steps`. In permissive mode the Worker returns `X-Media-Type-Mode: custom-synthesized` with `X-Cache-Risk: unbounded-custom-cardinality`. Toggle **Strict mode** and the same request returns `406 Not Acceptable` with `Link` alternates."
  - "Paste any public `https://` URL, or use the one-click `aifoc.us/hyper-content-negotiation` button, to run the SSRF-guarded `/transform` proxy (HTTPS only, private and metadata addresses blocked on every redirect hop, 512 KiB cap, 5 s timeout) through streaming `HTMLRewriter` extraction."
  - "Open **PageMorph** at `/app` for the consumer version: paste any article URL or pick a featured essay, then tap Manga, Slide Deck, 2-Host Podcast, Flashcards, or Riso Zine. Each tile is the same URL with a different `Accept` header, rendered without the protocol tooling."
  - "Use **Rewrite with live AI** (Port Authority AI Router, Chrome built-in `LanguageModel`, or local Ollama) to rewrite panel dialogue, podcast turns, or a custom format in the browser, then compare latency and changed fields against the edge output, or **Revert**."
inspiration_posts:
  - title: "hyper content negotiation"
    href: "/hyper-content-negotiation/"
  - title: "intercepting the web with an llm"
    href: "/interception/"
hypothesis:
  claim: "Any well-formed `type/subtype` can select a distinct, useful representation of one canonical URL without breaking HTTP semantics, as long as the server keeps a bounded registry for caching, reports registration status honestly, and refuses unknown types with `406` when strict."
  confirm_signal: "All six faux types and arbitrary custom types return `200` from the same URL with `Vary: Accept`, `Content-Location`, and `Link` alternates; parameters change the output (`reading=ltr` flips panel order, `panels=4` drops scenes, `hosts=3` adds a voice); `?export=svg` yields a valid `image/svg+xml` page; and `?strict=1` returns `406` for `theater/stage-play` while `comic/manga` still returns `200`."
  falsify_signal: "Failure modes: deterministic compilation that only reshuffles source sentences and reads as filler; custom types whose cache cardinality is unbounded under `Vary: Accept`; browsers and intermediaries that send their own `Accept` on navigation so the faux types only work from `fetch()` or `curl`; and live AI rewrites that add details not present in the source page."
glossary:
  - term: "RFC 9110 Accept"
    href: "https://www.rfc-editor.org/rfc/rfc9110#section-12.5.1"
    summary: "The request header listing media ranges the client prefers, with parameters (`; reading=rtl`) and q-values from 0 to 1."
  - term: "IANA Media Types Registry"
    href: "https://www.iana.org/assignments/media-types/media-types.xhtml"
    summary: "The official list of top-level types and subtypes. `comic`, `deck`, `study`, `visual`, and `code` are not registered top-level types."
  - term: "RFC 6838 Media Type Registration"
    href: "https://www.rfc-editor.org/rfc/rfc6838"
    summary: "Registration procedures for standards, vendor (`vnd.`), and personal trees, and the reason `x-` subtypes are discouraged."
  - term: "406 Not Acceptable"
    href: "https://www.rfc-editor.org/rfc/rfc9110#section-15.5.7"
    summary: "The status a server may return when it cannot serve any of the requested media ranges, used here as the strict-mode falsifier."
  - term: "Vary Header"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Vary"
    summary: "Tells shared caches which request headers change the response; every distinct `Accept` value becomes a separate cache key."
  - term: "Cloudflare HTMLRewriter"
    href: "https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/"
    summary: "A streaming HTML parser in Workers that extracts headings, paragraphs, quotes, lists, and code from remote pages."
  - term: "Web Speech API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API"
    summary: "Browser speech synthesis that plays the `audio/podcast` script with alternating voices, since the edge returns a script rather than audio bytes."
open_questions:
  - "Should modes of consumption (comic, deck, podcast) be expressed as media types at all, or as a separate preference header or client hint with an enumerated vocabulary?"
  - "What is the smallest registry of representation modes that covers most reading contexts while keeping `Vary: Accept` cache keys bounded?"
  - "How should a server label a model-generated representation so caches, crawlers, and readers can tell it apart from author-written content?"
iterations:
  - date: "2026-12-02"
    summary: "Added PageMorph at `/app` on the same Worker: a consumer front end with featured essays, a URL box, five format tiles (manga with RTL/LTR and SVG export, slide deck, two-host podcast with Web Speech, flashcards, Riso zine), and an optional bring-your-own-model rewrite drawer. The studio and PageMorph share `lib/comic-view.js`, `lib/live-ai.js`, and `renderers.js`."
  - date: "2026-12-02"
    summary: "Shipped the RFC 9110 negotiator with six faux types plus custom `type/subtype` synthesis and strict `406`, the SSRF-guarded `HTMLRewriter` `/transform` proxy, a shared scene graph for the browser manga page and `?export=svg`, slide/podcast/flashcard/zine/spec-tree renderers, a browser-side live AI rewrite bar, the wire inspector, and the IANA and RFC 9110 reality matrix."
related_labs:
  - title: "hyper content negotiation lab"
    href: "/labs/web-protocols/hyper-content-negotiation-lab/"
    note: "Uses registered types (`text/markdown`, `application/ld+json`, `image/png`, `audio/wav`) on one URL; this studio pushes the same mechanism into unregistered faux types."
  - title: "signed web citations"
    href: "/labs/web-protocols/signed-web-citations/"
    note: "Signs negotiated payloads so a quoted passage can be traced back to the canonical source."
live_url: "https://malleable-accept-studio.kinlan-test.workers.dev"
demo_app_url: "https://malleable-accept-studio.kinlan-test.workers.dev/app"
demo_app_label: "Open PageMorph app (/app)"
repo_url: "https://github.com/PaulKinlan/malleable-accept-studio"
embed_height: 820
embed_allow: "language-model; clipboard-write"
primitives:
  - "HTTP Accept Header"
  - "Media Type Parameters"
  - "Vary: Accept"
  - "HTTP 406 Not Acceptable"
  - "Content-Location"
  - "Link Headers"
  - "HTMLRewriter"
  - "SVG"
  - "Web Speech API"
  - "LanguageModel"
graduated_post: ""
---

## Under the hood

[Malleable Accept Studio](https://malleable-accept-studio.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/malleable-accept-studio)) is a Cloudflare Worker with three parts: `src/negotiate.ts` parses `Accept` per [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110#section-12.5.1) (quoted parameters, q-values, specificity, token grammar), `src/transforms.ts` compiles a structured document into panels, slides, podcast turns, flashcards, zine pages, or a concept graph, and `src/worker.ts` emits the protocol headers.

Try it from a terminal:

```sh
curl -i https://malleable-accept-studio.kinlan-test.workers.dev/pages/hyper-content-negotiation \
  -H 'Accept: comic/manga; reading=ltr; panels=6'

curl -o manga.svg 'https://malleable-accept-studio.kinlan-test.workers.dev/pages/hyper-content-negotiation?export=svg' \
  -H 'Accept: comic/manga'

curl -i 'https://malleable-accept-studio.kinlan-test.workers.dev/pages/hyper-content-negotiation?strict=1' \
  -H 'Accept: theater/stage-play'
```

Every response echoes the negotiated type in `Content-Type`, sets `Vary: Accept`, `Content-Location`, and `Link` alternates for all representations, and reports `X-IANA-Registered`, `X-Syntax-Valid-RFC9110`, `X-Cache-Risk`, `X-Source-Bytes`, and `X-Extraction-Parser`. The comic panels are drawn by `public/comic-art.js`, a DOM-free scene graph that the browser converts with `createElementNS` and the Worker serializes for `?export=svg`.

The edge compile never calls a model: it selects and rearranges sentences, quotes, lists, and code from the source. The optional live AI bar sends the rendered text fields and a source excerpt to a provider you choose ([Port Authority AI Router](https://port-authority.dev/ai-router/), Chrome's built-in `LanguageModel`, or local Ollama) so the two outputs can be compared side by side. The [hyper content negotiation lab](/labs/web-protocols/hyper-content-negotiation-lab/) covers the registered-type version of the same idea.

[PageMorph](https://malleable-accept-studio.kinlan-test.workers.dev/app) is the same Worker with the protocol tooling removed: paste a URL, tap a format tile, and each tile issues one `fetch()` with a different `Accept` header against the same canonical URL.
