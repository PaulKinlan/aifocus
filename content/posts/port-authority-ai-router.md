---
title: "bring your own llm key to any website without handing it over"
seotitle: "Port Authority AI Router: use your own LLM account on any website over MessagePort without exposing API keys"
slug: port-authority-ai-router
description: "How Port Authority isolates user API keys on a trusted browser origin behind CSP-locked call workers, Web Crypto key wrapping, and attenuated MessagePorts, and runs the Pi coding agent in the browser with zero API keys."
date: 2026-12-02T12:00:00.000Z
draft: true
authors:
  - paulkinlan
---
Ok, this is a really long post, but I think it showcases something that I've been thinking about a lot since last year's post "[calling apis from the browser shouldn't mean exposing keys](/dangerous/)" in which I wrote about an awkward split facing anyone building a client-side web app that calls a language model, which results in two unfortuntate situations:

1. You have to run a backend proxy just to hide a provider API key, which means paying for every visitor's inference calls, operating a server, and securing a new proxy surface.
2. You need to ask visitors to paste their own API key directly into your page (relying on escape hatches like `anthropic-dangerous-direct-browser-access` or `dangerouslyAllowBrowser`), at which point every script running on your origin can read the raw key string and exfiltrate it anywhere.

Before I go further, there has been some progress to solve the problem I described. [OpenAI has a partner app program](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites) that lets use your subscription inside another app, and so does [Anthropic](https://support.claude.com/en/articles/18467148-use-your-claude-platform-account-in-a-third-party-app).

Back to my post, I pointed to Web Cryptography's [`CryptoKey`](https://w3c.github.io/webcrypto/#cryptokey-interface) little known "opaque handles" object that enables keys to be stored in IndexedDB that scripts can invoke without reading the underlying key bytes, and I floated floated a platform-level `Subscription` or `Session` concept which would allow the browser to hold on the user's behalf and applies to a model API, so a page can use "my preferred service" and "my identity" without ever seeing a key and without the developer running a proxy. That primitive does not exist yet, so the question became what a browser-native pattern for delegated model access could look like with the primitives that ship today.

I built an experiment to test how far existing web platform primitives can carry this today: the [Port Authority AI Router](https://port-authority.dev/ai-router/) ([source on GitHub](https://github.com/PaulKinlan/port-authority), live router origin at [llmchannel.dev](https://llmchannel.dev/)).

The core design flips credential custody. You store your provider API keys once on a dedicated router origin (`llmchannel.dev`). Any third-party website that needs model inference asks the router for access. You see the requesting site's browser-verified origin in a popup, select an account and model, and set a request count and day limit. The site receives a [`MessagePort`](https://html.spec.whatwg.org/multipage/web-messaging.html#message-ports) that streams completions without ever touching the API key. There is no backend API server and no server-side grant database — the Cloudflare Worker serving the router only delivers static HTML and JavaScript (and returns HTTP `410 Gone` on the old `/r/` route from an earlier prototype that stored grants server-side).

Everything below comes directly from building, attacking, and testing that architecture in Chromium. The same router now also backs a full coding agent: the [Pi agent harness](https://port-authority.dev/pi/) runs a tool-calling agent loop, file tools, and a JavaScript sandbox entirely in the browser with zero API keys anywhere in the page.

## Try Chat and Pi inline

You can try both demos right here using your own key saved on [llmchannel.dev](https://llmchannel.dev/) (or Chrome's built-in `LanguageModel` if available). Because Port Authority refuses router handshakes inside nested frames (`parent !== top`) to prevent origin-borrowing, and top-level `/chat/` and `/pi/` set `X-Frame-Options: DENY` and `frame-ancestors 'none'` against clickjacking, this page connects to `llmchannel.dev` directly under `aifoc.us` and uses `ai.lend()` to transfer bounded `MessagePort`s into dedicated in-memory embed routes (`port-authority.dev/chat/embed/` and `port-authority.dev/pi/embed/`) that cannot reach saved IndexedDB conversations, OPFS workspaces, or `showDirectoryPicker()` folders.

{{< port-authority-demos >}}

## The end-to-end data flow

Before the details, here is the whole path in one place. The diagram below groups every component by trust zone — the untrusted host site, an opaque sandbox, the router origin at top level and partitioned under the host, the single-endpoint call worker, and the model endpoints. Each scenario walks a real flow hop by hop and lists what crosses each boundary, whether the raw API key or the prompt is visible at that point, and which browser primitive enforces it. Scenario 4 marks the hooks that are proposals rather than shipped code.

{{< iframe "/port-authority-flow.html" "760" "Interactive Port Authority AI Router and Pi coding agent data-flow diagram" >}}

The short version: the key is plaintext in JavaScript in exactly two places — the input field on `llmchannel.dev/#add` when you first save an account, and the call worker while a request is in flight. Every other context holds either ciphertext with a non-extractable `CryptoKey`, or a `MessagePort`.

## The developer surface: MessagePorts, Chat Completions, and attenuation

From a host site's perspective, connecting to a user's model takes a single ES module import from the router origin (`sites/router/router.js`):

```js
import { connect } from "https://llmchannel.dev/router.js";

const ai = await connect();              // embeds hidden frame.html, transfers a MessagePort

button.onclick = async () => {
  if (!ai.ready) await ai.choose();      // opens pick.html popup; requires a user gesture
  if (!ai.ready) return;                 // user cancelled

  for await (const piece of ai.prompt("Write a haiku about harbours")) {
    output.textContent += piece;
  }
};

ai.model   // { id: "anthropic", provider: "Anthropic", name: "claude-sonnet-5-5", account: "Work key" }
ai.left    // remaining requests on this site's grant
ai.mode    // "frame" or "window"
```

When `connect()` runs, it appends a hidden `<iframe>` pointing at `https://llmchannel.dev/frame.html` with `allow="language-model"` (so the frame can invoke Chrome's on-device Prompt API if available) and `referrerPolicy="no-referrer"` (so the router's static host never receives the embedding site in a `Referer` header). It creates a [`MessageChannel`](https://html.spec.whatwg.org/multipage/web-messaging.html#message-channels), transfers `port2` into the iframe with `targetOrigin` pinned to the router's origin, and keeps `port1` for prompts.

Each call to `ai.prompt()` opens a fresh reply `MessageChannel` for that single request, streaming chunks as an async iterable with `.text()`, `.cancel()`, and `.usage`.

### OpenAI-compatible Chat Completions over Hawser

Most existing browser AI code already expects the [OpenAI Chat Completions](https://platform.openai.com/docs/api-reference/chat) request and response shape rather than a bespoke protocol. The router exposes `ai.chat.completions.create()` over the same grant and limits:

```js
const stream = await ai.chat.completions.create(
  {
    messages: [
      { role: "system", content: "You write short cards." },
      { role: "user", content: "A card for Ada, who passed her exam." },
    ],
    stream: true,
  },
  { signal: controller.signal },
);

for await (const chunk of stream) {
  output.textContent += chunk.choices[0]?.delta?.content ?? "";
}
```

Rather than hand-rolling another RPC layer for this surface, `router.js` dynamically loads [Hawser](https://port-authority.dev/comlink/) (`sites/shared/hawser.js`), a single-file, zero-dependency `MessagePort` RPC library inspired by Comlink. Hawser batches chained calls in a single microtask, forwards `AbortSignal` instances across ports, proxies async iterators with `Symbol.dispose` and `FinalizationRegistry` cleanup, blocks prototype-chain traversal (`__proto__`, `constructor`, `prototype`), and raises `LinkClosedError` when the remote context disappears.

On the first `create()` call, `router.js` asks the router's worker (`frame-worker.js`) for a dedicated `{ t: "api" }` sub-port. Inside `frame-worker.js`, Hawser exposes `chatApi()` with an explicit path allowlist:

```js
expose(
  chatApi((request, signal) => answer(request, budget, signal), () => (grant ? grant.model : null)),
  line.port1,
  { only: ["chat.completions.create"] },
);
```

Because the user selected the model in the router popup, `chat.js` ignores the request's `model` field and reports the actual model in the completion object. Supported fields are `messages` (`system`, `developer`, `user`, `assistant`, and `tool`), `stream`, `stream_options.include_usage`, `max_completion_tokens` / `max_tokens` (defaulting to `600`, capped at `4000`), `temperature`, `top_p`, `stop` (up to 4 strings), `tools` (up to 64 function definitions, rejecting `strict: true`), `tool_choice`, and `parallel_tool_calls`. Any unsupported option — including a non-text `response_format` or `n !== 1` — fails loudly with an OpenAI-shaped error object carrying `status`, `code`, `type`, and `param` (`401` for `no-grant` or `key-refused`, `429` for `limit`, `499` for `cancelled`, `503` for `closed` or `storage`).

User messages can include `image_url` parts (`https:` URLs or base64 `data:` URLs for PNG, JPEG, GIF, or WebP, capped at 8 MB per image and 20 images per request), which `providers.js` translates to Anthropic's image blocks or OpenAI-compatible `image_url` parts. Tool calling follows the same strict boundary: the router never executes functions. It returns `finish_reason: "tool_calls"` and leaves execution to the host page, counting every `create()` round-trip as one request against the grant. Chrome's on-device `LanguageModel` only handles text, so sending images or tools while that provider is active returns an explicit `unsupported` error.

### Attenuated sub-ports with `ai.lend()`

Because access is represented by a `MessagePort` rather than a bearer string, a host site can delegate a narrower slice of its grant to a [Dedicated Worker](https://html.spec.whatwg.org/multipage/workers.html#dedicated-workers-and-the-worker-interface) or a third-party `<iframe>`:

```js
// Host page
const port = await ai.lend({ requests: 3 });
worker.postMessage({ job: "summarise" }, [port]);

// Inside the worker (or a third-origin iframe)
import { fromPort } from "https://llmchannel.dev/router.js";

onmessage = async (event) => {
  const ai = fromPort(event.ports[0]);
  const text = await ai.prompt("Summarise this in one line: ...").text();
};
```

In `frame-worker.js`, `lend()` creates a new `MessageChannel` backed by the same stored grant plus an independent per-port `{ left: n }` budget. That lent port also supports `chat.completions.create()` within its budget, shuts off once its budget hits zero, and cannot re-lend (`message.t === "lend" && !budget`) or wipe the host site's grant (`message.t === "forget" && !budget`).

Five live sites exercise these flows against the same `llmchannel.dev` router, each receiving its own per-origin grant:

- [AI Router explainer & live tester](https://port-authority.dev/ai-router/) — embeds the router directly on the documentation page and logs every protocol action.
- [Chat](https://port-authority.dev/chat/) — a full client-side chat interface with no backend or built-in key, plus a toggle to compare hidden-iframe mode against popup-fallback mode.
- [Pi Agent Harness](https://port-authority.dev/pi/) — a tool-calling coding agent built on `@mariozechner/pi-agent-core`, with file tools over OPFS and a zero-network JavaScript sandbox, holding nothing but a router `MessagePort` (covered in detail [below](#running-a-full-coding-agent-with-zero-keys-pi-on-port-authority)).
- [Stem and Petal](https://pa-florist.kinlan-test.workers.dev/card/) — streams bouquet gift-card copy and lends a 2-request sub-port to a third-origin `<iframe>`.
- [Harbour Street Library](https://pa-library.kinlan-test.workers.dev/digest/) — transfers its port into a Web Worker to summarize books and lends a sub-port capped at 3 requests.

## Surviving storage partitioning without `requestStorageAccess()`

The hardest architectural constraint in modern browsers is [Client-Side Storage Partitioning](https://privacycg.github.io/storage-partitioning/) (shipped across Chrome 115+, Firefox, and Safari).

When `https://pa-florist.kinlan-test.workers.dev` embeds `https://llmchannel.dev/frame.html`, the browser keys every storage and same-origin broadcast primitive inside that iframe by both the top-level site and the embedded origin: `localStorage`, [`IndexedDB`](https://w3c.github.io/IndexedDB/), the Cache API, `SharedWorker`, `BroadcastChannel`, and Service Workers are all isolated per embedding site.

That creates a clean split between two browsing contexts on `llmchannel.dev`:

- **A top-level router popup (`pick.html`)** runs in the router's unpartitioned top-level storage partition, so it can read your saved accounts. Keeping a visible popup open for every website, however, is poor UX.
- **A hidden router iframe (`frame.html`)** persists inside the host page across reloads and serves prompts silently, but its partitioned storage starts empty and cannot read the accounts stored at top-level `llmchannel.dev`.

The browser specification offers one escape hatch — [`document.requestStorageAccess()`](https://privacycg.github.io/storage-access/) — and I deliberately avoided it. Requesting unpartitioned storage requires a user gesture inside the iframe and a browser permission prompt (impossible for a hidden iframe), exhibits inconsistent cross-browser behavior, and breaks least privilege: it would expose *every* saved provider account inside every embedded iframe instead of placing one scoped grant inside one host site's partition.

Cross-document messaging via [`window.postMessage()`](https://html.spec.whatwg.org/multipage/web-messaging.html#posting-messages) is *not* partitioned. A top-level popup on `llmchannel.dev` can still post directly to a same-origin `<iframe>` embedded inside another site and transfer a `MessagePort` between them.

### Three channels and zero MITM relays

Putting an untrusted host page between a popup and an iframe raises an immediate threat: a man-in-the-middle relay. A hostile page can create two `MessageChannel`s, hand one end to the popup and one end to the iframe, and proxy messages between them while logging everything in transit.

Port Authority prevents this by separating traffic across three strictly typed channels:

| Channel | Created by | Held by | Carries |
| :--- | :--- | :--- | :--- |
| **A. Site ↔ Iframe** | Host site (`openFrame()`) | Host site and `frame-worker.js` inside `frame.html` | Prompts and streamed replies |
| **B. Site ↔ Popup** | Host site (`connect()`) | Host site and `frame-worker.js` inside `pick.html` | Prompts and replies only in popup-fallback mode when no iframe answers (never used alongside C) |
| **C. Popup ↔ Iframe** | Router popup (`findFrame()`) | `pick.html` and `frame.html` | Verified host origin, ephemeral public key, grant, encrypted key copy, and `stop` command |

Any port supplied by the host page (Channel A or Channel B) is treated exclusively as an untrusted prompt port. Credentials and grants never travel on a site-created port.

To establish Channel C without letting the host page mediate the introduction, `pick.js` relies on the narrow cross-origin `Window` surface defined in the [HTML Standard (`CrossOriginProperties`)](https://html.spec.whatwg.org/multipage/nav-history-apis.html#crossoriginproperties-(-o-)). Even though `window.opener` belongs to the untrusted host origin (so `document`, storage, `location.href`, and event listeners throw `SecurityError`), the browser still exposes `opener.length` and indexed child frame references `opener[i]` for `postMessage()`:

```js
// sites/router/pick.js — findFrame()
for (let i = 0; i < count; i++) {
  tries.push(new Promise((resolve) => {
    const line = new MessageChannel();
    line.port1.onmessage = (event) => {
      if (event.data && event.data.t === "site" && event.data.site) {
        resolve({ line: line.port1, ...event.data });
      }
    };
    try {
      opener[i].postMessage({ router: "picker" }, location.origin, [line.port2]);
    } catch { /* not ours */ }
  }));
}
```

Three browser-enforced properties close the relay and decoy attacks:

1. **`targetOrigin` filtering.** Because `opener[i].postMessage(...)` sets `targetOrigin` to `location.origin` (`https://llmchannel.dev`), the browser drops the message and transferred `port2` for every frame on any other origin — including same-origin host decoys, `data:` opaque frames, and sandboxed copies of `frame.html` that lack `allow-same-origin`.
2. **Browser-stamped `event.origin` and `event.source`.** On initial load, `frame.js` accepts exactly one `{ router: "hello" }` handshake where `event.source === parent && parent !== window && parent === top`, and records `site = event.origin` directly from the browser. When `{ router: "picker" }` arrives, `frame.js` checks `event.origin === location.origin` before accepting the port and replying with `{ t: "site", site, current, pub }`. A host page posting a forged `{ router: "picker" }` carries the host's `event.origin` and is discarded.
3. **One-time origin binding on transfer.** Messages sent over a `MessagePort` always report an empty string for `event.origin`, so origin cannot be re-checked per message. That holds because a `MessagePort` is strictly transferable — posting `line.port2` neuters the sender's reference and cannot be cloned. One end never left `pick.html`, and the browser delivered the other end exclusively to a `llmchannel.dev` iframe that verified `event.origin` on arrival.

If no iframe replies within 2,500 ms (or the host page passed `#window` after detecting a blocked iframe), `pick.js` falls back to Channel B: it posts `{ router: "picker-ready" }` to `opener`, accepts the host's prompt port with `event.source === opener`, runs `startHost()` directly inside the popup window, and keeps the popup open.

## Zero-plaintext handover and Web Crypto key wrapping

Even over Channel C, the API key does not cross in plaintext, and neither `pick.html` nor `frame.html` holds raw key strings in storage.

### Encrypted keys at rest on the router origin

In `sites/router/store.js`, each saved account is split across two browser stores:

- Non-secret metadata (`id`, `provider`, `label`, `models`, and the last four key characters `ends`) lives in `localStorage` under `router.accounts`, allowing newly added accounts to trigger the browser's `storage` event inside an open picker popup immediately.
- The API key itself is encrypted in `IndexedDB` (`router-accounts` database, `secrets` store) using a per-account `AES-GCM` 256-bit [`CryptoKey`](https://w3c.github.io/webcrypto/#cryptokey-interface) generated with `extractable: false` and usages `["encrypt", "decrypt", "wrapKey", "unwrapKey"]`, paired with a random 12-byte IV. (If a browser blocks IndexedDB altogether, `store.js` falls back to keeping the text in `localStorage` so the account still functions.)

### Ephemeral ECDH re-wrapping (`seal.js`)

When `frame.js` replies on Channel C, it calls `host.offer()` → `seal.js` `offer()`, which generates an ephemeral non-extractable `ECDH` `P-256` key pair (`["deriveKey"]`) and sends only the exported JWK public key (`pub`) to `pick.html`.

When you click **Allow**, `pick.js` fetches the account's `{ sealed, key }` record via `secretOf()` and calls `reseal(pub, secret)` in `sites/router/seal.js`:

```js
// sites/router/seal.js — reseal()
const pair = await crypto.subtle.generateKey(CURVE, false, ["deriveKey"]);
const to = await crypto.subtle.deriveKey(
  { name: "ECDH", public: await theirs(pub) },
  pair.privateKey,
  AES,
  false,
  ["wrapKey"],
);
// HMAC accepts arbitrary key byte lengths, carrying the API key bytes inside Web Crypto.
const inside = await crypto.subtle.unwrapKey(
  "raw",
  bytes(kept.sealed.data),
  kept.key,
  { name: "AES-GCM", iv: bytes(kept.sealed.iv) },
  { name: "HMAC", hash: "SHA-256" },
  true,
  ["sign"],
);
const iv = crypto.getRandomValues(new Uint8Array(12));
const data = await crypto.subtle.wrapKey("raw", inside, to, { name: "AES-GCM", iv });
return { from: await crypto.subtle.exportKey("jwk", pair.publicKey), iv: text64(iv), data: text64(data) };
```

Because `HMAC` accepts raw keys of arbitrary length, `unwrapKey()` followed by `wrapKey()` re-encrypts the API key from the top-level storage key directly to the iframe's ephemeral ECDH-derived key inside the browser's Web Crypto engine. The popup's JavaScript never reads the API key as a string or `ArrayBuffer`.

On the receiving end in `host.js`, `mine.open(grant.sealed.from)` derives an `AES-GCM` 256-bit `CryptoKey` with `extractable: false` and usages narrowed strictly to `["decrypt"]`. That non-extractable decrypt key and the `{ iv, data }` ciphertext are handed to `frame-worker.js` and persisted together in the iframe's partitioned `IndexedDB` database (`router`, object store `grants`, keyed by `site`).

It is worth being precise about what Web Crypto wrapping buys and what it does not. Because `wrapKey()` requires `extractable: true` on the transient `inside` handle, arbitrary malicious script executing on the router's own origin could still invoke `crypto.subtle` directly against stored keys. The security guarantee is defense in depth: stored handles cannot be exported out of IndexedDB, no plaintext crosses `postMessage` or sits in `frame.js` / `frame-worker.js` memory, and raw key text exists in JavaScript in only two places — the input field when you first add an account on `llmchannel.dev`, and the call worker while an upstream request is in flight.

### Atomic request accounting in partitioned IndexedDB

Inside `frame-worker.js`, every prompt runs through `grants.js` `change(site, fn)`, which reads the grant, verifies `stateOf(kept) === "active"` (checking both `Date.now() > grant.expires` and `grant.used >= grant.requests`), increments `used`, and writes back inside a single `readwrite` IndexedDB transaction. If two tabs or two embedded router iframes on the same host site fire requests simultaneously, IndexedDB serializes the transactions so the counter cannot be raced past the cap. When either limit hits — or when you click **Stop** in the popup — the worker deletes the entire grant record (metadata, ciphertext, and non-extractable decrypt key) and notifies sibling tabs over `BroadcastChannel("router.grant:" + site)`.

## Single-endpoint egress containment in Call Workers

Neither `frame.html`, `pick.html`, nor `frame-worker.js` can talk to the network at all. `src/worker.js` serves every one of them with `connect-src 'none'`. Decryption and network egress are isolated inside a separate Dedicated Worker per provider: `/call-worker/<provider>.js` (`sites/router/call-worker.js`).

Under [W3C Content Security Policy Level 3](https://w3c.github.io/webappsec-csp/), a Dedicated Worker enforces the `Content-Security-Policy` response header delivered on its own script URL rather than inheriting the spawning document's policy. When `src/worker.js` serves `/call-worker/anthropic.js`, it attaches a three-directive header pinned to a single endpoint:

```http
Content-Security-Policy: default-src 'none'; script-src 'self'; connect-src https://api.anthropic.com/v1/messages
```

Each supported provider URL in `ROUTER_ENDPOINTS` (`src/worker.js`, verified by unit tests against `endpointOf()` in `sites/router/providers.js`) gets its own single-endpoint route:

| Route | Allowed `connect-src` endpoint |
| :--- | :--- |
| `/call-worker/anthropic.js` | `https://api.anthropic.com/v1/messages` |
| `/call-worker/openai.js` | `https://api.openai.com/v1/chat/completions` |
| `/call-worker/openrouter.js` | `https://openrouter.ai/api/v1/chat/completions` |
| `/call-worker/gemini.js` | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` |
| `/call-worker/ollama.js` | `http://localhost:11434/v1/chat/completions` |

Running decryption in a Dedicated Worker closes an exfiltration channel that page-level CSP cannot block. A script inside an HTML document can always assign `location.href` to leak data in a top-level navigation. A Dedicated Worker has no DOM, no `location` navigation, no `<form>`, and no `<img>`, `<link>`, or `<iframe>` elements. Combined with `script-src 'self'` and `default-src 'none'`, the browser constrains outbound traffic from `calling.js` to the single allowlisted provider URL. When you switch a site from Anthropic to OpenAI, `host.js` waits for in-flight requests to finish, terminates `/call-worker/anthropic.js`, and spawns `/call-worker/openai.js`.

CSP `connect-src` governs `fetch()`, XHR, WebSockets, and subresources, but it was never designed as a complete egress firewall: navigations, preloads, DNS prefetch, WebRTC, and WebTransport sit outside or at the edge of what it covers. So `src/worker.js` (`routerConnectionAllowlist()`, lines 93–112) also sends the companion [WICG `Connection-Allowlist`](https://github.com/WICG/connection-allowlists) header ([draft spec](https://wicg.github.io/connection-allowlists/)) on every router context that matters. A call worker or call page gets `(response-origin "<its one provider endpoint>")`, `frame.html`, `frame-worker.js`, and `sw.js` get `(response-origin)`, `pick.html` adds only the two Google Fonts origins, and `quiet.js` gets `()` — no connections at all. In browsers that implement the proposal, this closes the non-fetch paths with the same single-endpoint rule; in browsers that do not, the header is ignored and CSP still applies.

### Runtime CSP self-check and `/call/<provider>` fallback

Because worker-script CSP enforcement has historically varied across engines, `call-worker.js` refuses to accept a port or encrypted key until it verifies its active policy at runtime:

```js
// sites/router/call-worker.js
const heldTo = () => new Promise((resolve) => {
  const late = setTimeout(() => resolve(null), 1500);
  addEventListener("securitypolicyviolation", (event) => {
    clearTimeout(late);
    resolve(event.originalPolicy);
  }, { once: true });
  fetch("/csp-self-check-expected-to-be-blocked").then(
    () => { clearTimeout(late); resolve(null); },
    () => {},
  );
});
```

If the browser enforces the worker's CSP, that `fetch()` is blocked before hitting the network and fires a `securitypolicyviolation` event whose `originalPolicy` must match `callWorkerPolicy(provider)` verbatim (after whitespace normalization). If a browser fails to enforce worker CSP, `src/worker.js` responds to `/csp-self-check-expected-to-be-blocked` with an immediate `204 No Content`, so the worker detects the missing enforcement at once and posts `{ t: "unfit" }` instead of waiting out a timeout.

When a worker reports `unfit` — or fails to load because the router origin is offline — `caller.js` falls back to a hidden iframe at `/call/<provider>` (`sites/router/call.js`). That document carries the same single-endpoint `connect-src` plus `base-uri 'none'; form-action 'none'`, and only accepts a port when `event.origin === location.origin && event.source === parent`.

### Keeping API keys invisible to the caching Service Worker

Because the router has no backend API, an outage on `llmchannel.dev` should not break active grants. `sites/router/sw.js` pre-caches the router's static assets (`FILES`) using a network-first strategy with a 4-second timeout fallback, preserving original CSP headers on cached responses and running under its own `default-src 'none'; connect-src 'self'` policy.

That introduces a subtle security conflict: a [Service Worker](https://w3c.github.io/ServiceWorker/) normally intercepts every `fetch()` made by clients under its scope — which would hand the outbound provider request (including `x-api-key` or `Authorization: Bearer`) to `sw.js`.

Port Authority resolves this with three mechanisms working together (`keep.js`, `quiet.js`, `sw.js`, `caller.js`):

1. **Scope isolation via a no-op Service Worker (`quiet.js`).** Call workers live under `/call-worker/`, and `keep.js` registers `quiet.js` strictly for `{ scope: "/call-worker/" }` with CSP `default-src 'none'`. `quiet.js` registers `install` and `activate` listeners only — it has **no `fetch` handler**. Under the Service Workers specification, browsers skip invoking a Service Worker that has no fetch event handler, so call-worker fetches go straight to the network without touching any Service Worker script. `caller.js` waits for `quiet.js` to activate before spawning a call worker.
2. **Offline fallback with the Static Routing API.** Because caching a worker script would place it under `sw.js`, call workers are deliberately excluded from `sw.js`'s cache. When `llmchannel.dev` is offline, `callWorker()` cannot load a fresh script and `caller.js` falls back to the cached `/call/<provider>` iframe. During `sw.js` installation, it registers a [Service Worker Static Routing API](https://w3c.github.io/ServiceWorker/#dom-installevent-addroutes) rule via `event.addRoutes(...)` routing any request whose origin is not `location.origin` straight to `source: "network"`, keeping outbound provider keys out of `sw.js` in fallback mode as well.
3. **Cross-origin boot caching.** Because `router.js` and `hawser.js` are imported by third-party host pages outside the router's Service Worker scope, `src/worker.js` serves those two paths with `Cache-Control: max-age=60, stale-while-revalidate=604800`, letting recently visited sites boot from the HTTP cache for up to a week if the router origin goes dark.

## Running a full coding agent with zero keys: Pi on Port Authority

A chat box is the easy case. The harder test of the "capability, not credential" idea is a coding agent: a loop that calls the model many times per task, receives tool calls, reads and writes files, executes code, and feeds results back. On a typical setup that agent holds an API key in an environment variable or config file, and anything it executes can read it.

[`port-authority.dev/pi/`](https://port-authority.dev/pi/) runs that loop in the browser with zero API keys anywhere in the page. There is no key field in `sites/main/pi/`, nothing in `localStorage`, and no backend. The agent holds a single `MessagePort` into the router, bounded by the request cap and day limit you set in the popup. Every agent turn is one `chat.completions.create()` request against that grant. The top-level `/pi/` and `/chat/` pages keep `X-Frame-Options: DENY` and `frame-ancestors 'none'` so they cannot be framed for clickjacking; the `/pi/embed/` and `/chat/embed/` routes used in the inline demo above allow framing only from this site, run strictly in memory (no OPFS, IndexedDB, or `showDirectoryPicker()`), and accept only lent `MessagePort`s via `fromPort()`.

### `pi-agent-core` and the router stream bridge

The agent loop is Mario Zechner's [`pi`](https://github.com/badlogic/pi-mono) toolkit: `sites/main/pi/app.js` imports `@mariozechner/pi-agent-core@0.73.1` and `@mariozechner/pi-ai@0.73.1` from esm.sh and builds a standard `Agent`. The only Port Authority-specific part is the `streamFn`:

```js
// sites/main/pi/app.js — bootPiSdk()
agent = new core.Agent({
  initialState: { systemPrompt: DEFAULT_SYSTEM_PROMPT, model: routerModelObject(), thinkingLevel: "off", tools, messages: [] },
  streamFn: createRouterStreamFn(() => ai, piAi.createAssistantMessageEventStream),
  beforeToolCall: async (ctx, signal) => maybeRequestApproval(ctx, signal),
});
```

`createRouterStreamFn()` in `sites/main/pi/router-stream.js` adapts the router's OpenAI-compatible surface to pi's event stream. `piContextToOpenAI()` converts the agent's context into a Chat Completions body — system prompt, user text and image parts, assistant `tool_calls`, and `toolResult` messages mapped to `role: "tool"` with their `tool_call_id` — and the bridge sends it over the port:

```js
// sites/main/pi/router-stream.js — createRouterStreamFn()
const { messages, tools } = piContextToOpenAI(context);
const body = {
  messages,
  stream: true,
  stream_options: { include_usage: true },
  max_completion_tokens: requestedMax,          // capped at 4000
  ...(tools.length ? { tools, tool_choice: "auto" } : {}),
};
const createOptions = options?.signal ? { signal: options.signal } : {};
const routerStream = await ai.chat.completions.create(body, createOptions);
```

Three details took most of the work:

- **Streaming tool calls.** Providers stream `delta.tool_calls` fragments keyed by `index`, sometimes with an `id` arriving late. The bridge assembles them into tool-call slots by index and id, emits pi's `toolcall_start` / `toolcall_delta` / `toolcall_end` events, parses the accumulated JSON arguments, and maps `finish_reason: "tool_calls"` to pi's `toolUse` stop reason. The router itself executes zero tools; it returns the calls and the page decides what to run.
- **Gemini thought signatures.** Gemini's OpenAI-compatible endpoint attaches a [thought signature](https://ai.google.dev/gemini-api/docs/thought-signatures) to function calls as `extra_content.google.thought_signature`, and multi-turn tool use fails unless it is sent back. The bridge stores it on the pi `toolCall` block as `thoughtSignature` and `piContextToOpenAI()` replays it on the next request.
- **Failed turns.** An aborted or errored assistant turn can leave a partial tool call with no matching result, which providers reject on the next request. `piContextToOpenAI()` drops tool calls from any assistant message whose `stopReason` is `"error"` or `"aborted"`, and drops the message entirely if it has no text. Per pi's `StreamFn` contract, the bridge never throws: a missing grant, a `limit` error, or an `AbortSignal` firing becomes a terminal `{ type: "error", reason }` event.

`test/pi.unit.mjs` runs the bridge against the real router `chatApi()`: chunked tool calls, abort and disconnected-router handling, a multi-turn Gemini exchange that carries `thought_signature` through to `finish_reason: "stop"`, and the partial-tool-call scrub.

### Workspace and tools

`sites/main/pi/workspace.js` provides three backends behind one interface: an [Origin Private File System](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) directory (`navigator.storage.getDirectory()`, folder `pi-harness-v1`), an in-memory fallback, and a real local folder opened with [`showDirectoryPicker({ mode: "readwrite" })`](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker) where supported. A fresh OPFS workspace is seeded with a small "Pocket Storefront" project — pricing helpers in `math.js`, a deliberately failing `math.test.js`, and an `index.html` preview — so the first prompt can be "run the tests, find the bug, fix it". `normalizePath()` rejects absolute paths, backslashes, null bytes, and `..` traversal before any tool touches a file.

`sites/main/pi/tools.js` defines seven pi `AgentTool`s with plain JSON Schema parameters: `ls`, `read` (line-numbered, with `offset`/`limit`), `edit` (exact replacement that requires a unique `oldText` match), `write`, `grep` (regex or literal, up to 80 matches), `delete`, and `run_js`. The **Ask before edits** toggle routes `write`, `edit`, and `delete` through `beforeToolCall` → `maybeRequestApproval()`, which shows the diff or file preview and returns `{ block: true, reason: "User denied the tool call." }` on deny. Mounting a local folder switches that toggle on automatically. While a turn is streaming, **Steer** queues a message with `agent.steer()` and **Follow-up** with `agent.followUp()`.

### The zero-network JavaScript sandbox

`run_js` is where untrusted, model-written code runs, so it gets its own boundary. `runInSandbox()` in `sites/main/pi/sandbox.js` creates a hidden `<iframe sandbox="allow-scripts">` — no `allow-same-origin`, so the frame has an opaque origin and cannot reach the page's DOM, OPFS, cookies, or storage — and loads an inline document whose CSP is `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'`. No `connect-src`, no `img-src`: the code has no network path at all.

The page transfers one end of a fresh `MessageChannel` with a `{ t: "run", code, files, entryPath }` message containing a snapshot of the workspace files. Inside the frame, `rewriteEsmToFactoryBody()` rewrites `import`/`export` lines into async factory bodies so workspace ES modules can import each other without `blob:` URLs or network fetches; bare specifiers and imports that escape the workspace root are refused. The sandbox exposes `console`, `readFile()`, `loadModule()`, `assert()`, and `assertEqual()`, caps captured logs at 64 KiB, and posts `{ ok, stdout, stderr, result }` once on the port. The page enforces a 5,000 ms default timeout, honours the tool's `AbortSignal`, and removes the iframe after every run.

`buildPreviewSrcdoc()` applies the same boundary to the HTML preview: it inlines local stylesheets, bundles relative module scripts through the same rewriter, and injects `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:` before rendering into a `sandbox="allow-scripts"` frame.

Put together, the layers are concentric. The model-written code runs in an opaque, zero-network iframe; the agent that orchestrates it runs on the host page with a bounded `MessagePort` and no credentials; the router worker that counts requests cannot open the key; and the call worker that can open the key can talk to one URL. Compromising any inner layer does not yield the key. The [Pi sandboxed VM harness](/labs/browser-delivered-vms/pi-sandboxed-vm-harness/) lab takes the same pi-style loop one step further, replacing the JavaScript iframe with a full offline Linux 7.x guest in a browser worker so `bash`, `awk`, and `sh` test suites run with the same zero-key property.

## Adversarial verification and header compatibility

Security assumptions in cross-origin messaging break easily on edge cases, so Port Authority ships three end-to-end Playwright test suites alongside an interactive [Attack Lab](https://port-authority.dev/ai-router/attacks/) (`sites/main/ai-router/attacks/index.html`) that runs eight attacks live against the real router in your browser.

### Testing against an actively hostile host page (`test/hostile.mjs`)

In `test/hostile.mjs`, Playwright runs Chromium with storage partitioning explicitly enabled (Playwright disables it by default, so `test/real-browser.mjs` re-enables it) against mock Anthropic SSE endpoints. Before `router.js` loads, the hostile host page:

- Monkey-patches `MessageChannel`, `MessagePort.prototype.postMessage`, `window.postMessage`, `window.open`, and a capturing `message` listener to record every message and port it touches.
- Inserts three decoy iframes ahead of the real router iframe: a same-origin `srcdoc` frame, an opaque `data:` URL frame, and the real `/frame.html` inside `sandbox="allow-scripts"`.
- Attempts direct cross-origin DOM, `localStorage`, `addEventListener`, `postMessage` replacement, and `Worker` reads against both the router iframe and the popup window (every attempt throws `SecurityError` or returns nothing).
- Posts a forged `{ router: "picker" }` carrying a 100,000-request grant and a `stop` command to the iframe, attempts a second `{ router: "hello" }`, and bombards the popup every 150 ms with forged `{ t: "site", site: "https://bank.example" }` and `{ t: "stored" }` messages.

After approving a 5-request grant and running a completion, the test searches everything the hostile page captured for the API key, the ciphertext (`grant.sealed.data`), and the grant ID — none appear, zero Channel C messages are seen, and the three decoy frames receive nothing.

Next, the hostile page tries to exceed its 5-request quota: it sends privileged worker messages (`grant`, `init`, `current`, `caller`, `stop`) on a lent port, clears its own `localStorage`, `sessionStorage`, `indexedDB`, and `caches`, opens a second router iframe, and races parallel prompts through both frames simultaneously. It receives exactly 5 total responses, fails with `limit` on the 6th, and both frames transition to `ready: false` with the stored grant and decrypt key deleted.

The one attack in the [Attack Lab](https://port-authority.dev/ai-router/attacks/) that succeeds is **Attack 8: a look-alike popup**. No web platform API prevents a hostile site from opening a popup styled identically to `pick.html` on its own origin. Only the browser's address bar exposes the spoof, which is why `pick.html` never displays an API key input field — keys are entered only on `llmchannel.dev/#add` in a tab opened by the user.

### Real-world HTTP isolation header constraints (`test/site-headers.mjs`)

A host site's response headers determine two things: whether it can embed `llmchannel.dev/frame.html`, and whether a popup opened via `window.open()` retains a `window.opener` handle. `test/site-headers.mjs` serves a test host under 15 header combinations plus Chrome's `--test-third-party-cookie-phaseout` flag and runs the full chooser and completion flow against each:

| Host site header or context | Router behavior | Verified in `site-headers.mjs` |
| :--- | :--- | :--- |
| Standard site (no isolation headers) | Hidden iframe (`mode: "frame"`) | Tested |
| `Cross-Origin-Opener-Policy: same-origin-allow-popups` or `noopener-allow-popups` | Hidden iframe (`mode: "frame"`) — `window.opener` stays intact | Tested |
| [`Document-Isolation-Policy: isolate-and-require-corp`](https://github.com/WICG/document-isolation-policy) | Hidden iframe (`mode: "frame"`), even while `crossOriginIsolated === true` | Tested |
| Third-party cookies blocked (`--test-third-party-cookie-phaseout`) | Hidden iframe (`mode: "frame"`) — partitioned storage remains available | Tested |
| `Content-Security-Policy: frame-src 'none'` | Popup fallback (`mode: "window"`) — popup stays open | Tested |
| [`Cross-Origin-Embedder-Policy`](https://html.spec.whatwg.org/multipage/browsers.html#coep): `require-corp` or `credentialless` | Popup fallback (`mode: "window"`) — router frame is blocked without CORP/COEP | Tested |
| [`Cross-Origin-Opener-Policy: same-origin`](https://html.spec.whatwg.org/multipage/browsers.html#cross-origin-opener-policies) (alone or with COEP for `SharedArrayBuffer`) | **Unsupported (`cut-off`)** — browser severs `window.opener`; `choose()` checks via `HEAD` and rejects with `code: "cut-off"` | Tested |
| Opaque origin (`CSP: sandbox` without `allow-same-origin`, or non-HTTP(S) such as `file://`) | **Unsupported (`no-address`)** — `choose()` refuses without opening a popup; manual popup open is rejected by `pick.js` | Tested (sandbox) / Code inspection (`file://`) |
| Host site embedded inside another site's `<iframe>` | **Refused intentionally** — `frame.js` (`parent !== top`) and `pick.js` (`opener !== opener.top`) both reject to prevent origin-borrowing | Tested |

That `Document-Isolation-Policy` row is notable: sites that previously needed `COOP: same-origin` + `COEP` to enable `SharedArrayBuffer` (breaking `window.opener`) can achieve `crossOriginIsolated` under `Document-Isolation-Policy: isolate-and-require-corp` while keeping the hidden-iframe router path working.

### Trust boundaries and residual risks

| Component | Reads raw API key | Reads prompts | Holds |
| :--- | :--- | :--- | :--- |
| Host site | No | Yes (it authored them) | A `MessagePort` (Channel A or B) |
| Pi agent page (`/pi/`) | No | Yes (it builds each turn) | A `MessagePort`, the OPFS or mounted-folder workspace, pi agent state |
| Pi JS sandbox (`sandbox.js`) | No | No (tool code and a file snapshot only) | Nothing persistent; opaque origin, `default-src 'none'`, removed after each run |
| Router iframe (`frame.html`) | No | No | Partitioned IndexedDB grant, ciphertext, and non-extractable `["decrypt"]` `CryptoKey` |
| Main worker (`frame-worker.js`) | No | Yes (forwards to call worker) | Active ports and atomic request counter |
| Call worker (`call-worker.js`) | Only in memory during an active request | Yes (sends upstream) | No persistent state, no DOM, single-endpoint `connect-src` CSP |
| Router popup & home page | Not from storage (input box only when adding an account) | No | Top-level encrypted accounts + local audit log of granted sites (`router.allowed`) |
| Router server | No | No | Static HTML/JS files only (no API routes, no database) |
| Model provider | Yes (issued the key) | Yes | Prompts and completions per provider retention policy |

## Subscriptions you rent vs. a router you own

In [calling apis from the browser shouldn't mean exposing keys](/dangerous/) I asked for a browser-level `Subscription` or `Session` that a site could use on my behalf — my preferred provider, my identity — rather than more browser API keys or more backend proxies. The industry has since shipped a version of "use your subscription in other software", but it runs in the opposite direction.

[Apps in ChatGPT](https://openai.com/index/introducing-apps-in-chatgpt/) (built with the [Apps SDK](https://developers.openai.com/apps-sdk) on MCP) and Anthropic's [Claude connectors](https://www.anthropic.com/news/connectors-directory) and [directory](https://claude.ai/directory) bring third-party services *into* the vendor's assistant. Your subscription stays inside ChatGPT or Claude; a booking site or design tool becomes a tool or widget rendered there, reached through the vendor's review process and directory, with the vendor's model and the vendor's policies mediating each call. That is a reasonable product, but it is the app-store shape: the provider owns the surface, the distribution, and the meter.

The router inverts that. The account lives in your browser on an origin you choose; the *website* is the host, and the model is a capability the site borrows for a bounded number of requests:

| | Provider-owned app ecosystem | User-owned client-side router |
| :--- | :--- | :--- |
| Where the experience runs | Inside the vendor's assistant UI | On any open web origin, in its own UI |
| Who approves participating sites | Vendor review / directory listing | You, per origin, in the router popup |
| Models available | That vendor's models | Any configured provider: Anthropic, OpenAI, OpenRouter, Gemini, Chrome's on-device `LanguageModel`, or local Ollama |
| What the site holds | Server-side integration with the vendor | A `MessagePort` with a request cap and expiry |
| Who sees prompts in transit | Vendor platform and the app's backend | Your browser and the provider you picked; no intermediary server |
| Revocation | Vendor account settings | Request/day limits, **Stop** in the popup, or key rotation at the provider |

It is not the platform primitive I asked for — a malicious router origin is still a single point of trust, and the popup flow is more friction than a built-in permission prompt — but it demonstrates the shape such a primitive could take: user-held credentials, origin-scoped and attenuated grants, and no developer-run proxy.

## The router as a programmable client-side proxy

Once every model request from every site passes through one worker you control, that worker becomes a place to enforce your own policy, not just the site's. In `frame-worker.js`, `ai.prompt()`, `ai.chat.completions.create()`, Pi agent turns, and lent sub-ports all funnel into `answer(request, budget, signal)` before anything reaches `/call-worker/`. Today it enforces budgets and counts tokens. None of the following is implemented yet, but each slots into that function before `askOver()` (scenario 4 in the diagram above walks through them):

- **Outbound PII, secret, and canary detection.** Scan `wanted.messages` for API-key patterns, card numbers, email addresses, or planted canary strings, then block, redact, or ask in the popup. The host page cannot route around it, because it has no other path to the provider. [Agent Containment Lab](/labs/browser-containment/agent-containment-lab/) and [Slice Capability Mesh](/labs/browser-containment/slice-capability-mesh/) test canary-based exfiltration detection on the same browser primitives.
- **Indirect prompt-injection filtering.** Injected instructions usually arrive in tool results and retrieved text — exactly the `role: "tool"` messages a Pi turn carries. The router could tag or quarantine instruction-shaped content there, or refuse tool schemas built for exfiltration. [ACP Context Firewall Lab](/labs/agent-bridges-and-discovery/acp-context-firewall-lab/) measures how far a mediation proxy like this gets against eight reverse-exfiltration vectors, and where per-origin clean-room contexts do better.
- **Cross-site budgets and local audit logs.** Per-site `tokensIn` / `tokensOut` already exist in each grant. Because grants live in per-site storage partitions, a cross-site total or audit view has to be collected by the top-level popup (which already keeps the `router.allowed` last-seen log) rather than by `frame-worker.js` alone — still with no server.
- **Local vs. cloud routing.** Today the provider is fixed per grant (`builtin` sends requests to Chrome's on-device `LanguageModel` in the frame window; Ollama goes through a localhost-only call worker). A per-request policy could keep sensitive or simple prompts on-device and send the rest to a cloud model, without the site knowing or caring which ran.
- **Attenuated delegation all the way down.** `ai.lend({ requests: n })` already hands a Worker or third-party iframe a sub-port with its own budget that cannot re-lend or wipe the grant. The same pattern extends to a per-sub-port policy: a lent port that may only use the local model, or only text without tools.

The common thread with Pi is that none of this requires trusting the site. The site gets a narrow channel; the person decides what that channel permits.

## Honest gaps and where this pattern goes next

Building the router end-to-end surfaced several hard constraints that are worth stating plainly rather than hiding behind the architecture diagram:

- **No global kill switch across partitioned storage.** Because there is no central backend, each frame-mode grant lives only inside that host site's partitioned storage bucket. Top-level `llmchannel.dev` cannot reach into `pa-florist`'s partition to delete a grant; `router.allowed` is strictly a last-seen audit log updated whenever you open `pick.html` from that site. Deleting an account on `llmchannel.dev` warns which origins still hold copies. Grants expire automatically via their request and day limits, or immediately when you open the popup from that site and click **Stop** (or rotate the key at your provider). Popup-fallback sites are the one exception because their grants sit in top-level router storage.
- **Request caps are not spend caps.** A 20-request grant still allows 20 large prompts with 20 attached images each. In addition, the request counter decrements before the upstream fetch (so an upstream error still consumes a request), while token usage is tallied afterward (so closing a tab mid-stream undercounts tokens).
- **Provider CORS is mandatory.** Direct browser fetches require [CORS](https://fetch.spec.whatwg.org/#http-cors-protocol) support from the model provider. Anthropic allows direct browser requests when `anthropic-dangerous-direct-browser-access: true` is sent; providers that omit CORS headers cannot be reached from a call worker.
- **Trust in code delivery remains.** The origin that serves the strict CSP headers also serves the JavaScript files. A compromise of the static host could ship modified scripts alongside a weakened policy. Verifiable script transparency (confirming the served bundle matches a published build) is still an open gap, and local disk access to a user's browser profile can still access the browser's key store alongside the IndexedDB ciphertext. (Your own DevTools Network panel also shows the outbound provider request header in your own browser; third-party sites still cannot read it.)
- **Cross-browser and live-provider verification is incomplete.** `test/hostile.mjs`, `test/site-headers.mjs`, and `test/offline.mjs` currently run in Chromium against mock provider servers. Firefox, Safari, mobile browsers (where popup-fallback mode often opens a background-suspended tab), and live production runs against OpenRouter, Gemini, and Ollama still need verification. Multimodal support currently covers image inputs and function tool calls only — no audio, file uploads, image generation outputs, or `strict` structured JSON outputs yet.

### Beyond LLMs

Nothing about this six-part structure — top-level secret custody, per-site hidden iframe, `targetOrigin`-locked `opener[i].postMessage` handover, capability `MessagePort`, self-expiring partitioned grants, and popup fallback — is specific to language models. It combines Port Authority's [introduce](https://port-authority.dev/patterns/introduce/) and [attenuate](https://port-authority.dev/patterns/attenuate/) patterns and applies equally to signing keys, contacts stores, payment handlers, or local agent bridges.

It also sits directly alongside several threads I have been exploring on this site:

- In [calling apis from the browser shouldn't mean exposing keys](/dangerous/), I outlined the problem space; this router is the zero-backend browser-custody answer, while [Keyless Browser Proxy](/labs/delegated-authority/keyless-browser-proxy/) explores the opposite pole (origin-verified ephemeral HMAC-SHA256 tokens metered in a Cloudflare Durable Object `QuotaLedger`) and [Passkey Attenuated Capabilities](/labs/delegated-authority/passkey-agent-caps/) tests hardware-backed WebAuthn PRF and ECDSA P-256 dollar-capped delegation.
- In [the browser is the sandbox](/the-browser-is-the-sandbox/), I looked at CSP and Workers as an isolation boundary for untrusted model loops; [Agent Containment Lab](/labs/browser-containment/agent-containment-lab/) and [Slice Capability Mesh](/labs/browser-containment/slice-capability-mesh/) test those egress and storage boundaries directly against canary collectors and non-extractable AES-GCM keys.
- In [extensible web apps](/extensible-web-apps/) and [Malleable Worker Plugin Shell](/labs/agent-meshes/malleable-worker-shell/), user-added plugins run inside isolated Workers over typed `MessageChannel`s — the exact same capability boundary that lets `ai.lend({ requests: n })` hand a bounded model connection to a Worker or third-party iframe without handing over the account behind it.
- Four newer labs push these exact primitives further: [CSP & Iframe Sandbox Studio](/labs/browser-containment/csp-iframe-sandbox-studio/) benchmarks `hawser.js`-style narrowed, revocable `MessagePort` bridges and 4 Worker isolation topologies across two live origins; [Custodian Narrow MCP Gateway](/labs/delegated-authority/custodian-narrow-mcp-gateway/) combines a 4-tool MCP front door and dual ECDSA P-256 proofs with the same Dedicated Worker `securitypolicyviolation.originalPolicy` CSP self-check; [MessagePort Intent & ACP Bridge](/labs/agent-bridges-and-discovery/messageport-intent-acp-bridge/) applies top-level popup storage partitioning and attenuated single-tool `MessagePort` handoffs to web intents and ACP sessions; and [ACP Context Firewall Lab](/labs/agent-bridges-and-discovery/acp-context-firewall-lab/) tests 8 reverse-exfiltration vectors against a `port-authority`-style mediation proxy versus browser-native per-origin clean-room contexts.
- [Pi Sandboxed VM Harness](/labs/browser-delivered-vms/pi-sandboxed-vm-harness/) continues the progression from [`/pi/`](https://port-authority.dev/pi/): where Pi's `run_js` runs model-written JavaScript in an opaque, zero-network iframe, the lab runs a pi-style `read`/`write`/`edit`/`bash` loop inside a full offline Linux 7.x guest in a browser worker, with credentials and inference kept outside the guest.

To inspect the implementation or try breaking it yourself, start with the [AI router explainer](https://port-authority.dev/ai-router/), run the eight live scenarios in the [Attack Lab](https://port-authority.dev/ai-router/attacks/), give the [Pi agent harness](https://port-authority.dev/pi/) a task against its starter project, or read `sites/router/` and `sites/main/pi/` in the [Port Authority repository](https://github.com/PaulKinlan/port-authority).
