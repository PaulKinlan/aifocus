---
title: "hyper content negotiation lab"
seotitle: "Hyper Content Negotiation Lab"
description: "One canonical URL served as an article, a PNG poster, an SVG card, a WAV audio briefing, a WebVTT/storyboard movie reel, Markdown, JSON-LD, or JSON, selected by the HTTP Accept header, with five negotiation mechanisms compared side by side."
date: 2026-12-01T09:11:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "4. Network Stack, Content Negotiation & Protocols"
why: "Readers now consume the same content as text, images, audio, and short video, but the web mostly serves one HTML page per URL and leaves every other format to separate apps or URLs. HTTP has negotiated content types for 30 years; this lab tests how far a single canonical URL can stretch across media types before caching, cost, or fidelity break."
enables: "A Universal Reader that turns any public page into the format the reader prefers: an article, a downloadable poster, an audio briefing, or a lean-back movie reel that can be recorded to `.webm` in the browser. All formats come from one URL through `Accept`, `300 Multiple Choices`, `Prefer`/Client Hints, or a deferred `202 Accepted` job."
how_it_works:
  - "Pick a built-in doc or paste any public `https://` URL (try `https://aifoc.us/hyper-content-negotiation/`) and switch formats in the Universal Reader. Each tab is a real `fetch()` with a different `Accept` header: `text/html`, `image/png`, `image/svg+xml`, `audio/wav`, `text/vtt` + `application/vnd.aifocus.storyboard+json`, `text/markdown`, `application/ld+json`, `application/json`."
  - "Open the Movie Reel tab to play the storyboard on a `<canvas>` with captions and optional `speechSynthesis` voiceover, then use **Record & Export .webm** (`canvas.captureStream()` + `MediaRecorder`) to save a video file locally."
  - "Run the 5 Mechanisms switcher: proactive `Accept` + `Vary`, reactive `300 Multiple Choices`, `Prefer: return=minimal` / `Save-Data` / `Sec-CH-Prefers-Color-Scheme`, a deferred `202 Accepted` transcode job with `Location` + `Retry-After`, and client-side transformation of a single Markdown fetch."
  - "Check the evidence panels: byte/gzip/token table across all nine formats, the `HTMLRewriter` extraction audit, strict `406 Not Acceptable` for `video/mp4`, and the `/api/cache-probe` test showing `Vary: Accept` holding cache hits while a free-form `Accept-Prompt` drops them to 0%."
inspiration_posts:
  - title: "hyper content negotiation"
    href: "/hyper-content-negotiation/"
hypothesis:
  claim: "Standard RFC 9110 negotiation on one canonical URL can serve text, image, audio, and timed-media representations of the same document while keeping caches bounded, because every variant is selected by enumerated media types and low-cardinality hints instead of free-form prompts."
  confirm_signal: "The same `/docs/:slug` or `/negotiate?url=` endpoint returns a decodable PNG, valid SVG, RIFF/WAVE audio, WebVTT, and storyboard JSON alongside HTML/Markdown/JSON-LD; `300` lists real byte costs; `Prefer` and `Save-Data` shrink payloads with `Preference-Applied`; and `Vary` stays limited to `Accept, Prefer, Save-Data, Sec-CH-Prefers-Color-Scheme`."
  falsify_signal: "Failure modes: lossy HTML extraction that drops `<pre>`, `<table>`, or list structure before rendering; media formats too slow to render synchronously at the edge (pushing them into `202` jobs); and high-cardinality headers such as `Accept-Prompt` collapsing CDN cache hit rates to 0% when added to `Vary`."
glossary:
  - term: "RFC 9110 Accept Header"
    href: "https://www.rfc-editor.org/rfc/rfc9110#section-12.5.1"
    summary: "The request header listing the media types a client can use (such as `image/png` or `text/markdown`), ranked by `q` quality weights."
  - term: "Proactive vs Reactive Negotiation"
    href: "https://www.rfc-editor.org/rfc/rfc9110#section-12.1"
    summary: "Proactive: the server picks a representation from request headers. Reactive: the server answers `300 Multiple Choices` and the client picks from a list."
  - term: "Vary Header"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Vary"
    summary: "Tells shared caches which request headers change the response. Enumerated values (`Accept`, `Save-Data`) keep cache keys bounded; free-form values do not."
  - term: "RFC 7240 Prefer"
    href: "https://www.rfc-editor.org/rfc/rfc7240"
    summary: "A request header for optional preferences such as `return=minimal`; the server reports what it honoured in `Preference-Applied`."
  - term: "HTTP Client Hints"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Client_hints"
    summary: "Opt-in request headers like `Sec-CH-Prefers-Color-Scheme` and `Save-Data` that a server requests with `Accept-CH`."
  - term: "HTTP 202 Accepted"
    href: "https://www.rfc-editor.org/rfc/rfc9110#section-15.3.3"
    summary: "Signals that a request was accepted for processing that has not finished; paired with `Location` and `Retry-After` for polling."
  - term: "HTTP 406 Not Acceptable"
    href: "https://www.rfc-editor.org/rfc/rfc9110#section-15.5.7"
    summary: "Returned in strict mode when no representation matches the `Accept` header, here with `Link` alternates for every format that is available."
  - term: "PNG and WAV file formats"
    href: "https://www.w3.org/TR/png-3/"
    summary: "The poster is a real PNG (IHDR, zlib IDAT, CRC32, IEND) and the briefing a RIFF/WAVE PCM file, both encoded in plain TypeScript on the Worker."
  - term: "MediaRecorder API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder"
    summary: "Records a `canvas.captureStream()` into a `.webm` file in the browser, used to export the storyboard reel without a server-side video encoder."
  - term: "Cloudflare HTMLRewriter"
    href: "https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/"
    summary: "A streaming HTML parser in Cloudflare Workers that extracts headings, code blocks, lists, and tables from remote pages."
open_questions:
  - "Which representations belong behind proactive `Accept` and which should be reactive (`300`) or deferred (`202`) because they are expensive to render?"
  - "Should a browser advertise `audio/*` or `video/*` preferences for article URLs, and how would a user set that?"
  - "Where should negotiation draw the line between coarse standard media types and parameter-heavy headers such as `Accept-Prompt`?"
  - "How well do SSRF-guarded negotiation proxies interact with sites that return different content to bots than browsers?"
iterations:
  - date: "2026-12-01"
    summary: "Shipped `/docs/*` canonical endpoint, SSRF-hardened `/negotiate` HTTPS inspector, byte/token savings breakdown, and code blueprint."
  - date: "2026-12-01"
    summary: "Reordered workbench around hypothesis/confirm/falsify signals with live `Accept-Prompt` cache-collapse testing, CSP-safe syntax highlighting across all wire/code views, 700px responsive layout fixes, and `no-cache` static asset headers."
  - date: "2026-12-02"
    summary: "Removed inflated triple prose counting for honest byte/token ratios, upgraded HTML extraction to `HTMLRewriter` with `&mldr;` entity handling, added live `/api/cache-probe` Vary collapse endpoint, added real remote Gzip byte reporting, enforced strict HTTP `406` on unsupported `Accept` headers, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
  - date: "2026-12-02"
    summary: "Added multi-modal negotiation: zero-dependency `src/media.ts` renders `image/png` posters (5x7 bitmap font, zlib IDAT, CRC32), `image/svg+xml` cards, `audio/wav` briefings, `text/vtt` captions, and storyboard JSON from any built-in or remote page. Added `300 Multiple Choices`, `Prefer`/Client Hints, and `202 Accepted` deferred transcode jobs, and rebuilt the page around a Universal Reader with a canvas movie reel and `.webm` export. Added `/app` (AnyFormat Reader), a consumer reading app on the same Worker that switches between Read, Poster, Listen, and Watch Reel through `Accept`."
related_labs:
  - title: "malleable accept studio"
    href: "/labs/web-protocols/malleable-accept-studio/"
    note: "Explores faux media types and reader-chosen transforms on top of the same `Accept` negotiation."
  - title: "attribution & metering protocol lab"
    href: "/labs/web-protocols/attribution-metering-lab/"
    note: "Pairs compact content negotiation with signed referral/usage receipts."
  - title: "signed web citations"
    href: "/labs/web-protocols/signed-web-citations/"
    note: "Signs negotiated content payloads with RFC 9421 HTTP Message Signatures."
  - title: "web bot auth & aipref gate"
    href: "/labs/web-protocols/web-bot-auth-aipref-gate/"
    note: "Pairs origin content negotiation with request-side RFC 9421 bot authentication and `Content-Usage` policies."
live_url: "https://hyper-content-negotiation-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/hyper-content-negotiation-lab"
demo_app_url: "https://hyper-content-negotiation-lab.kinlan-test.workers.dev/app"
demo_app_label: "Open AnyFormat Reader (/app)"
embed_height: 900
primitives:
  - "HTTP Accept Header"
  - "Vary: Accept"
  - "HTTP 300 Multiple Choices"
  - "HTTP 202 Accepted"
  - "HTTP 406 Not Acceptable"
  - "Prefer / Preference-Applied"
  - "Client Hints (Accept-CH, Save-Data)"
  - "HTMLRewriter"
  - "Link Headers"
  - "image/png"
  - "image/svg+xml"
  - "audio/wav"
  - "text/vtt"
  - "MediaRecorder"
  - "text/markdown"
  - "application/ld+json"
graduated_post: ""
---

## Under the hood

[Hyper Content Negotiation Lab](https://hyper-content-negotiation-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/hyper-content-negotiation-lab)) follows the question in [hyper content negotiation](/hyper-content-negotiation/): if HTTP can already negotiate content types, how far can one URL go towards "whatever format the reader prefers"?

The lab page is the protocol explainer and benchmark bench. The same Worker also serves [AnyFormat Reader](https://hyper-content-negotiation-lab.kinlan-test.workers.dev/app) at `/app`: a reading app with no protocol panels, where Read, Poster, Listen, and Watch Reel are each a `fetch()` with a different `Accept` header against the same URL.

The Worker serves canonical [`/docs/hyper-content-negotiation`](https://hyper-content-negotiation-lab.kinlan-test.workers.dev/docs/hyper-content-negotiation) resources and an SSRF-guarded `/negotiate?url=https://...` proxy. Remote pages are parsed with Cloudflare's streaming [`HTMLRewriter`](https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/) into a structured document, with an extraction-fidelity audit for code blocks, lists, and tables. That one document is then compiled into nine representations:

| Accept | Output | How it is produced |
| --- | --- | --- |
| `text/html`, `text/markdown`, `application/ld+json`, `application/json` | Article, Markdown, Schema.org graph, JSON | String renderers in `src/negotiate.ts` |
| `image/png` | 800x520 poster card | Raster canvas + 5x7 bitmap font, PNG chunks with CRC32, IDAT compressed via `CompressionStream("deflate")` |
| `image/svg+xml` | Vector poster card | Escaped SVG template with section takeaways and reference badges |
| `audio/wav` | Audio briefing | 16-bit mono 16 kHz PCM: opening chord, one chime per section heading, syllable-paced tone envelope; `X-Audio-Chapters` lists cue times |
| `text/vtt`, `application/vnd.aifocus.storyboard+json` | Movie reel script | Timed scenes (headline, beat, narration, theme) derived from title, summary, sections, and links |

No generative model is involved: output is deterministic for a given page, so it can be cached under `Vary`. The audio is tones paced to the text, not speech; the browser's `speechSynthesis` provides optional voiceover. Video is not encoded on the server. `Accept: video/mp4` returns `406` in strict mode, or a `202 Accepted` job via `/api/async-transcode` whose completed manifest points at the storyboard, captions, and soundtrack. The page then composes those on a `<canvas>` and records `.webm` locally with [`MediaRecorder`](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder).

The five negotiation mechanisms shown in the lab:

1. **Proactive** — `Accept` picks the representation; responses carry `Vary`, `Content-Location`, and `Link` alternates for every format.
2. **Reactive** — `?mode=reactive` returns `300 Multiple Choices` listing each representation's media type, real byte size, and cacheability.
3. **Preferences and hints** — [`Prefer: return=minimal`](https://www.rfc-editor.org/rfc/rfc7240) and `Save-Data: on` trim the payload (reported in `Preference-Applied`); `Accept-CH: Sec-CH-Prefers-Color-Scheme` lets the browser request dark posters.
4. **Deferred** — `202 Accepted` with `Location` and `Retry-After`; the job is a stateless simulation whose state comes from the timestamp in the job ID.
5. **Client-mediated** — fetch Markdown once and transform it in the browser, the approach explored in [interception](/interception/).

`/api/cache-probe` keeps the cache argument concrete: enumerated headers keep the number of cache keys bounded, while a free-form `Accept-Prompt` header (from the essay) produces a new key on every request.
