---
title: "zero-key browser ai: lending a bounded messageport to chat and a coding agent"
seotitle: "Port Authority AI Router: use your own LLM account on any website over MessagePort without exposing API keys"
slug: port-authority-ai-router
description: "How Port Authority isolates user API keys on a dedicated browser origin behind CSP-locked call workers, Web Crypto key wrapping, and attenuated MessagePorts, and runs Chat and the Pi coding agent in the browser with zero API keys."
date: 2026-12-02T12:00:00.000Z
draft: true
authors:
  - paulkinlan
---

A forewarning, this is a really long post, but I think you will like it.

I have a very soft spot for the `MessageChannel` API. I think it's magical, and I've been building a side-passion project [port-authority.dev](https://port-authority.dev) that aims to showcase some of the patterns for inter-site or inter-frame communication that is enabled by the entangled `Port` API. It enables some experiences that I think most web developers don't know, including features like delegated discovery and subsequent communication between two apps that don't know about each other. During the development of this project it enabled me answer a problem that I found in "[calling apis from the browser shouldn't mean exposing keys](/dangerous/)" which highlighted the problem for  anyone building a client-side web app that calls a language model, you have to either:
1. Run a backend proxy just to hide a provider API key, which means paying for every visitor's inference calls, operating a server, and securing a new proxy surface.

Or

2. Ask visitors to paste their own API key directly into your page (relying on escape hatches like `anthropic-dangerous-direct-browser-access` or `dangerouslyAllowBrowser`), at which point every script running on your origin can read the raw key string and exfiltrate it anywhere.

Since then, providers have shipped ways to connect a consumer subscription to external software: [OpenAI's partner app program](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites), [Anthropic's third-party app accounts](https://support.claude.com/en/articles/18467148-use-your-claude-platform-account-in-a-third-party-app). Those either require the vendor to approve participating partner apps or move the third-party interface inside the vendor's assistant UI. What I wanted to show is that there is another path which I highlighted in my post and is closer to Web Cryptography's opaque [`CryptoKey`](https://w3c.github.io/webcrypto/#cryptokey-interface) handles in IndexedDB: a browser-held `Subscription` or `Session` that any open website can invoke against my chosen model without reading the key and without a developer-run proxy.

To test how far _existing_ web primitives can be pushed today, I built the [Port Authority AI Router](https://port-authority.dev/ai-router/) ([source on GitHub](https://github.com/PaulKinlan/port-authority), live router origin at [llmchannel.dev](https://llmchannel.dev/)). You save your provider API keys once on `llmchannel.dev` and on that site only (trust me...). Now, when any other website calls into the router, you see that site's browser-verified origin in a popup, pick an account and model, and set a request count and day limit. The site receives a [`MessagePort`](https://html.spec.whatwg.org/multipage/web-messaging.html#message-ports) that streams completions back to your host without ever touching the API key. There is no backend API server and no server-side grant database; the Cloudflare Worker serving the router delivers static HTML and JavaScript only. The fun thing is that using this router, I also built a [Pi agent harness](https://port-authority.dev/pi/), running a tool-calling coding agent loop, workspace tools, and a JavaScript sandbox in the browser with zero API keys anywhere in the page.

It's serioulsy pretty cool.

You can try both demos below using your own key saved on [llmchannel.dev](https://llmchannel.dev/) (or Chrome's built-in `LanguageModel` if available). Because Port Authority refuses router handshakes inside nested frames (`parent !== top`) to prevent origin-borrowing, and top-level `/chat/` and `/pi/` set `X-Frame-Options: DENY` and `frame-ancestors 'none'` against clickjacking, this page connects directly to `llmchannel.dev` under `aifoc.us`. Once granted access, `aifoc.us` calls `ai.lend()` to transfer bounded `MessagePort`s into dedicated in-memory embed routes (`port-authority.dev/chat/embed/` and `port-authority.dev/pi/embed/`) that cannot reach saved IndexedDB conversations, OPFS workspaces, or `showDirectoryPicker()` folders.

There's a lot of mechanics happenging that I will explain later, but I really want to get the demo to you.

{{< port-authority-demos >}}

## How data moves through the router

The diagram below groups every component by trust zone: the untrusted host site, an opaque sandbox, the router origin at top level and partitioned under the host, the single-endpoint call worker, and the model endpoints. Each scenario traces what crosses each boundary, where the API key or prompt is readable, and which browser primitive enforces the boundary (scenario 4 covers proposed policy hooks that are not shipped yet).

{{< iframe "/port-authority-flow.html" "760" "Interactive Port Authority AI Router and Pi coding agent data-flow diagram" >}}

The short version: the key is plaintext in JavaScript in only two places, the input field on `llmchannel.dev/#add` when you first save an account and the call worker while a request is in flight. Every other context holds either ciphertext with a non-extractable `CryptoKey`, or a `MessagePort`.

## What the host site sees

To see what a host site holds instead of an API key, start with the single ES module import from the router origin (`sites/router/router.js`):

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

When `connect()` runs, it appends a hidden `<iframe>` pointing at `https://llmchannel.dev/frame.html` with `allow="language-model"` (letting the frame invoke Chrome's on-device Prompt API if present) and `referrerPolicy="no-referrer"` (keeping the host URL out of `Referer` headers). It creates a [`MessageChannel`](https://html.spec.whatwg.org/multipage/web-messaging.html#message-channels), transfers `port2` into the iframe with `targetOrigin` pinned to `https://llmchannel.dev`, and keeps `port1` for prompts. Each `ai.prompt()` call opens a fresh reply `MessageChannel` for that single request, streaming chunks as an async iterable with `.text()`, `.cancel()`, and `.usage`.

Most browser AI code expects the [OpenAI Chat Completions](https://platform.openai.com/docs/api-reference/chat) shape rather than a bespoke protocol, so the router exposes `ai.chat.completions.create()` over the same grant and limits:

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

Rather than building another ad-hoc RPC layer, `router.js` dynamically loads [Hawser](https://port-authority.dev/comlink/) (`sites/shared/hawser.js`), a single-file `MessagePort` RPC library inspired by Comlink that batches chained calls in one microtask, forwards `AbortSignal`s, cleans up async iterators via `Symbol.dispose` and `FinalizationRegistry`, blocks prototype-chain walks (`__proto__`, `constructor`, `prototype`), and raises `LinkClosedError` when the other context goes away. On the first `create()` call, `router.js` asks `frame-worker.js` for a `{ t: "api" }` sub-port where Hawser exposes `chatApi()` behind an explicit path allowlist:

```js
expose(
  chatApi((request, signal) => answer(request, budget, signal), () => (grant ? grant.model : null)),
  line.port1,
  { only: ["chat.completions.create"] },
);
```

Because the user selected the model in `pick.html`, `chat.js` ignores the request's `model` field and stamps the real model onto the completion response. Supported options are `messages` (`system`, `developer`, `user`, `assistant`, and `tool`), `stream`, `stream_options.include_usage`, `max_completion_tokens` / `max_tokens` (defaulting to `600`, capped at `4000`), `temperature`, `top_p`, `stop` (up to 4 strings), `tools` (up to 64 function definitions, rejecting `strict: true`), `tool_choice`, and `parallel_tool_calls`. Unsupported options such as non-text `response_format` or `n !== 1` fail with OpenAI-shaped error objects carrying `status`, `code`, `type`, and `param` (`401` for `no-grant` or `key-refused`, `429` for `limit`, `499` for `cancelled`, `503` for `closed` or `storage`). User messages can carry `image_url` parts (`https:` or base64 `data:` URLs for PNG, JPEG, GIF, or WebP, capped at 8 MB per image and 20 images per request), which `providers.js` converts to Anthropic or OpenAI-compatible image blocks. The router never runs tools itself; it returns `finish_reason: "tool_calls"` and counts each `create()` round-trip as one request against the grant (Chrome's on-device `LanguageModel` accepts text only, so sending images or tools to it returns `unsupported`).

Because access lives in a `MessagePort` rather than a bearer string, a host page can also hand a narrower slice of its grant to a [Dedicated Worker](https://html.spec.whatwg.org/multipage/workers.html#dedicated-workers-and-the-worker-interface) or a third-party `<iframe>`:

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

In `frame-worker.js`, `lend()` creates a new `MessageChannel` backed by the same grant plus a per-port `{ left: n }` counter. Lent ports support `chat.completions.create()`, stop at zero requests, and cannot re-lend (`message.t === "lend" && !budget`) or wipe the host site's grant (`message.t === "forget" && !budget`). Two separate-origin demo apps use this alongside the embedded apps above: [Stem and Petal](https://pa-florist.kinlan-test.workers.dev/card/) lends a 2-request sub-port to a third-origin iframe widget, and [Harbour Street Library](https://pa-library.kinlan-test.workers.dev/digest/) moves its port into a Web Worker and lends a 3-request sub-port.

## Getting past storage partitioning and locking down the key

Running `connect()` and `pick.html` inside a real browser hits [Client-Side Storage Partitioning](https://privacycg.github.io/storage-partitioning/) (shipped in Chrome 115+, Firefox, and Safari). When `https://pa-florist.kinlan-test.workers.dev` embeds `https://llmchannel.dev/frame.html`, the browser keys `localStorage`, [`IndexedDB`](https://w3c.github.io/IndexedDB/), the Cache API, `SharedWorker`, `BroadcastChannel`, and Service Workers by both the top-level site and the embedded origin.

Because of that partitioning, the two `llmchannel.dev` contexts cannot share storage directly: the top-level popup (`pick.html`) can read your saved accounts but would have to stay open on screen to serve prompts, whereas the hidden iframe (`frame.html`) persists silently across reloads inside the host site but starts with an empty storage partition. I skipped [`document.requestStorageAccess()`](https://privacycg.github.io/storage-access/) because a hidden iframe cannot obtain a user gesture for its permission prompt, and granting unpartitioned storage would expose every saved account inside every embedded origin instead of placing one scoped grant inside one host partition.

Cross-document messaging via [`window.postMessage()`](https://html.spec.whatwg.org/multipage/web-messaging.html#posting-messages) is not partitioned, so `pick.html` can talk directly to the hidden `llmchannel.dev` iframe inside the host page. Putting an untrusted page between them still creates a risk that the page will interpose a pair of `MessageChannel`s and proxy messages while logging traffic. Port Authority closes that man-in-the-middle relay by keeping traffic split across three strictly typed channels:

| Channel | Created by | Held by | Carries |
| :--- | :--- | :--- | :--- |
| **A. Site ↔ Iframe** | Host site (`openFrame()`) | Host site and `frame-worker.js` inside `frame.html` | Prompts and streamed replies |
| **B. Site ↔ Popup** | Host site (`connect()`) | Host site and `frame-worker.js` inside `pick.html` | Prompts and replies only in popup-fallback mode when no iframe answers |
| **C. Popup ↔ Iframe** | Router popup (`findFrame()`) | `pick.html` and `frame.html` | Verified host origin, ephemeral public key, grant, encrypted key copy, and `stop` command |

Any port created by the host page (Channel A or Channel B) is treated strictly as an untrusted prompt port. Credentials and grants never cross it. To open Channel C without letting the host page broker the introduction, `pick.js` relies on the narrow cross-origin `Window` surface in the [HTML Standard (`CrossOriginProperties`)](https://html.spec.whatwg.org/multipage/nav-history-apis.html#crossoriginproperties-(-o-)): even though `window.opener` throws `SecurityError` on DOM or storage reads, `opener.length` and indexed frames `opener[i]` remain exposed for `postMessage()`:

```js
// sites/router/pick.js: findFrame()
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

Three browser checks keep decoy frames and forged handshakes out. Pinning `targetOrigin` to `location.origin` (`https://llmchannel.dev`) drops the message and transferred `port2` for any host decoy, `data:` frame, or sandboxed copy without `allow-same-origin`. On boot, `frame.js` accepts one `{ router: "hello" }` handshake only when `event.source === parent && parent !== window && parent === top`, records `site = event.origin`, and rejects any `{ router: "picker" }` whose `event.origin` is not `location.origin`. Finally, because `MessagePort` messages carry an empty `event.origin`, security rests on transferable ownership: `port2` is neutered in `pick.html` and delivered by the browser only to a same-origin `llmchannel.dev` iframe. If no iframe replies within 2,500 ms (for instance because the host sets `frame-src 'none'`), `pick.js` falls back to Channel B, posting `{ router: "picker-ready" }` to `opener` and keeping the popup open while prompts run.

Once `pick.html` has a browser-authenticated Channel C port to `frame.html`, the remaining problem is moving the API key across it without exposing plaintext. In `sites/router/store.js`, non-secret account metadata (`id`, `provider`, `label`, `models`, and the last four key characters `ends`) sits in `localStorage` under `router.accounts` so new accounts trigger `storage` events in open popups, while each API key is encrypted in `IndexedDB` (`router-accounts` / `secrets`) with a per-account 256-bit `AES-GCM` `CryptoKey` created with `extractable: false` and usages `["encrypt", "decrypt", "wrapKey", "unwrapKey"]` (falling back to `localStorage` only when a browser disables IndexedDB).

When `frame.js` answers Channel C, `seal.js` `offer()` creates an ephemeral non-extractable `ECDH` `P-256` key pair and sends only the exported JWK public key (`pub`) to `pick.html`. Clicking **Allow** calls `reseal(pub, secret)`:

```js
// sites/router/seal.js: reseal()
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

Because `HMAC` accepts arbitrary raw key lengths, `unwrapKey()` followed by `wrapKey()` re-encrypts the API key from top-level storage to the iframe's ephemeral ECDH-derived key inside Web Crypto without surfacing a JavaScript string or `ArrayBuffer` in the popup. In `host.js`, `mine.open(grant.sealed.from)` derives a non-extractable `AES-GCM` `CryptoKey` restricted to `["decrypt"]` and hands it alongside `{ iv, data }` to `frame-worker.js`, which stores the record in partitioned `IndexedDB` (`router` / `grants`, keyed by `site`). Although Web Crypto wrapping keeps raw keys out of IndexedDB exports, `postMessage` payloads, and `frame.js` / `frame-worker.js` memory, it does not stop XSS on `llmchannel.dev` itself because `wrapKey()` requires `extractable: true` on the transient `inside` handle. Inside `frame-worker.js`, `grants.js` `change(site, fn)` checks `Date.now() <= grant.expires` and `grant.used < grant.requests`, increments `used`, and commits in one `readwrite` IndexedDB transaction so concurrent tabs cannot race past the limit; once exhausted or stopped from the popup, the worker deletes the grant record and notifies sibling tabs over `BroadcastChannel("router.grant:" + site)`.

Because `frame.html`, `pick.html`, and `frame-worker.js` are all served with `connect-src 'none'`, none of the contexts holding the grant can contact a provider API. Decryption and outbound HTTPS requests move to a separate Dedicated Worker per provider at `/call-worker/<provider>.js` (`sites/router/call-worker.js`). Under [W3C Content Security Policy Level 3](https://w3c.github.io/webappsec-csp/), a Dedicated Worker takes the `Content-Security-Policy` header from its own script response rather than inheriting the spawning document's policy:

```http
Content-Security-Policy: default-src 'none'; script-src 'self'; connect-src https://api.anthropic.com/v1/messages
```

Each entry in `ROUTER_ENDPOINTS` (`src/worker.js`, checked by unit tests against `endpointOf()` in `sites/router/providers.js`) gets its own single-endpoint route:

| Route | Allowed `connect-src` endpoint |
| :--- | :--- |
| `/call-worker/anthropic.js` | `https://api.anthropic.com/v1/messages` |
| `/call-worker/openai.js` | `https://api.openai.com/v1/chat/completions` |
| `/call-worker/openrouter.js` | `https://openrouter.ai/api/v1/chat/completions` |
| `/call-worker/gemini.js` | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` |
| `/call-worker/ollama.js` | `http://localhost:11434/v1/chat/completions` |

Unlike an HTML document, a Dedicated Worker has no DOM, no `location.href` navigation, no `<form>`, and no `<img>` or `<link>` elements to leak data through navigations or subresources. When you switch from Anthropic to OpenAI, `host.js` drains active requests, terminates `/call-worker/anthropic.js`, and spawns `/call-worker/openai.js`. Because CSP `connect-src` still leaves gaps around preloads, DNS prefetch, WebRTC, and WebTransport on HTML contexts, `src/worker.js` (`routerConnectionAllowlist()`) also emits the draft [WICG `Connection-Allowlist`](https://github.com/WICG/connection-allowlists) header ([spec](https://wicg.github.io/connection-allowlists/)): `(response-origin "<endpoint>")` on call workers and call pages, `(response-origin)` on `frame.html`, `frame-worker.js`, and `sw.js`, Google Fonts origins only on `pick.html`, and `()` on `quiet.js`.

Worker CSP enforcement has varied across browser engines, so `call-worker.js` checks its active policy before accepting an encrypted key or port:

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

If CSP holds, that `fetch()` fires a `securitypolicyviolation` event whose `originalPolicy` must match `callWorkerPolicy(provider)`. If the browser skips worker CSP, `src/worker.js` returns `204 No Content` immediately so the worker replies `{ t: "unfit" }` right away, and `caller.js` falls back to a hidden `/call/<provider>` iframe (`sites/router/call.js`) carrying the same `connect-src` plus `base-uri 'none'; form-action 'none'`.

Offline caching introduced one more conflict: a [Service Worker](https://w3c.github.io/ServiceWorker/) on `llmchannel.dev` normally intercepts every `fetch()` under its scope, which would hand outbound provider `Authorization` / `x-api-key` headers to `sw.js`. Port Authority keeps provider keys out of `sw.js` with two mechanisms (`keep.js`, `quiet.js`, `sw.js`, `caller.js`). First, `keep.js` registers `quiet.js` at `{ scope: "/call-worker/" }` with CSP `default-src 'none'` and no `fetch` event listener; browsers skip calling a Service Worker with no fetch handler, so call-worker fetches go straight to the network. Second, `sw.js` excludes `/call-worker/` from its cache and uses the [Service Worker Static Routing API](https://w3c.github.io/ServiceWorker/#dom-installevent-addroutes) (`event.addRoutes()`) so any cross-origin request in `/call/<provider>` fallback mode routes directly to `source: "network"`. Host pages still need `router.js` and `hawser.js` before any router Service Worker runs, so `src/worker.js` serves those two scripts with `Cache-Control: max-age=60, stale-while-revalidate=604800`, letting recently visited sites boot from the HTTP cache for a week during an outage.

## Running the Pi coding agent with zero keys

Everything up to this point can be exercised with a single chat box. A coding agent stresses the same `MessagePort` across multi-turn tool calls, file edits, and untrusted code execution, where a typical local setup leaves an API key in an environment variable that any executed code can read.

[`port-authority.dev/pi/`](https://port-authority.dev/pi/) runs that loop in the browser with zero API keys anywhere in `sites/main/pi/`, `localStorage`, or a backend. Top-level `/pi/` and `/chat/` retain `X-Frame-Options: DENY` and `frame-ancestors 'none'` against clickjacking; the `/pi/embed/` and `/chat/embed/` routes shown earlier in this post allow framing only from this site, run strictly in memory (no OPFS, IndexedDB, or `showDirectoryPicker()`), and accept only lent `MessagePort`s via `fromPort()`.

Pi's agent loop comes from Mario Zechner's [`pi`](https://github.com/badlogic/pi-mono) toolkit: `sites/main/pi/app.js` imports `@mariozechner/pi-agent-core@0.73.1` and `@mariozechner/pi-ai@0.73.1` from esm.sh and swaps in `createRouterStreamFn()` from `sites/main/pi/router-stream.js`:

```js
// sites/main/pi/app.js: bootPiSdk()
agent = new core.Agent({
  initialState: { systemPrompt: DEFAULT_SYSTEM_PROMPT, model: routerModelObject(), thinkingLevel: "off", tools, messages: [] },
  streamFn: createRouterStreamFn(() => ai, piAi.createAssistantMessageEventStream),
  beforeToolCall: async (ctx, signal) => maybeRequestApproval(ctx, signal),
});
```

```js
// sites/main/pi/router-stream.js: createRouterStreamFn()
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

Most of the work in `router-stream.js` went into three provider edge cases covered by `test/pi.unit.mjs`: assembling chunked `delta.tool_calls` fragments keyed by `index` and late-arriving `id` values into pi's tool-call lifecycle events; preserving Gemini's `extra_content.google.thought_signature` on each `toolCall` ([thought signatures](https://ai.google.dev/gemini-api/docs/thought-signatures)) so multi-turn Gemini tool use does not fail validation on the next turn; and stripping orphaned tool calls from errored or aborted assistant turns before sending context back (converting missing-grant, `limit`, or abort failures into terminal `{ type: "error", reason }` stream events per pi's `StreamFn` contract).

For files and execution, `sites/main/pi/workspace.js` puts three storage backends behind one interface: an [Origin Private File System](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) workspace (`pi-harness-v1`), an in-memory fallback, and a local folder opened with [`showDirectoryPicker({ mode: "readwrite" })`](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker). A fresh workspace is seeded with a small "Pocket Storefront" project (`math.js`, a failing `math.test.js`, and an `index.html` preview), and `normalizePath()` blocks absolute paths, backslashes, null bytes, and `..` traversal. `sites/main/pi/tools.js` exposes seven `AgentTool`s (`ls`, `read`, `edit`, `write`, `grep`, `delete`, and `run_js`), gating destructive file calls behind `beforeToolCall` approval when **Ask before edits** is enabled (defaulting on for local folders) and queuing mid-turn instructions through `agent.steer()` and `agent.followUp()`.

Untrusted code in `run_js` executes via `runInSandbox()` (`sites/main/pi/sandbox.js`) inside a temporary `<iframe sandbox="allow-scripts">` with no `allow-same-origin` and CSP `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'`, denying network access, cookies, DOM access, and OPFS. `rewriteEsmToFactoryBody()` rewrites workspace ES module `import`/`export` statements into async factory functions so local modules can import one another without `blob:` URLs or network fetches, refusing bare specifiers and path traversal while exposing `console`, `readFile()`, `loadModule()`, `assert()`, and `assertEqual()` up to a 64 KiB log cap and a 5,000 ms timeout (`buildPreviewSrcdoc()` applies the same zero-network sandbox to HTML previews). Put together, the layers are concentric: model-written code runs in an opaque zero-network iframe, the agent on the host page holds only a bounded `MessagePort`, `frame-worker.js` counts requests without decrypting the key, and the call worker that decrypts the key can talk to one URL. Compromising any inner layer does not yield the key.

## Putting your own guardrails in the router

Because `ai.prompt()`, `ai.chat.completions.create()`, Pi agent turns, and lent sub-ports all funnel through `answer(request, budget, signal)` in `frame-worker.js` before reaching `/call-worker/`, that function is a single place to enforce user-defined egress policies. Today it enforces request budgets and counts tokens; none of the extensions below is implemented yet, though scenario 4 in the diagram above walks through how they slot in right before `askOver()`.

At that choke point, a router could scan `wanted.messages` for API keys, card numbers, emails, or canary tokens ([Agent Containment Lab](/labs/browser-containment/agent-containment-lab/)), or inspect `role: "tool"` outputs and tool schemas for prompt-injection instructions ([ACP Context Firewall Lab](/labs/agent-bridges-and-discovery/acp-context-firewall-lab/)). It could also enforce per-request local-vs-cloud routing (keeping sensitive prompts on Chrome's built-in `LanguageModel` or local Ollama without changing the site's code or exposing which backend answered), attach narrower model or tool restrictions to `ai.lend()` sub-ports, and let top-level `pick.html` roll up cross-site `tokensIn` / `tokensOut` logs from `router.allowed`. Because each hook would run inside `frame-worker.js` before `askOver()`, a host page could neither inspect the policy nor route around it, though today that function enforces only request caps and expiry.

## Limits and what transfers

Attack testing in `test/hostile.mjs` and the interactive [Attack Lab](https://port-authority.dev/ai-router/attacks/) exposes one threat that platform isolation cannot block: **Attack 8, a look-alike popup**. Any site can style an identical fake consent window on its own origin, leaving only the browser address bar to expose the spoof, which is why `pick.html` never renders an API key input box (keys are saved only on `llmchannel.dev/#add`). On the host side, header compatibility (`test/site-headers.mjs`) has one hard boundary: sites sent with `Cross-Origin-Opener-Policy: same-origin` sever `window.opener` and reject with `code: "cut-off"`, whereas [`Document-Isolation-Policy: isolate-and-require-corp`](https://github.com/WICG/document-isolation-policy) preserves both `crossOriginIsolated` and the hidden-iframe path.

Five architectural limits remain in the current build. There is no global kill switch across partitioned storage: deleting an account on `llmchannel.dev` warns which origins received grants, while existing grants end on cap or day expiry, when you open the popup from that site and click **Stop**, or when you rotate the provider key (popup-fallback grants sit in top-level router storage and are the one exception). Request caps are not spend caps: a 20-request grant still permits 20 long prompts with 20 attached images, increments before the upstream fetch, and tallies tokens afterward (so an aborted stream undercounts). Providers must also return [CORS](https://fetch.spec.whatwg.org/#http-cors-protocol) headers (`anthropic-dangerous-direct-browser-access: true` for Anthropic; providers without CORS cannot be reached from a call worker). Trust in static code delivery remains as well, since a compromise of `llmchannel.dev` could ship altered scripts alongside a weakened CSP, and your own browser profile's disk and DevTools Network panel still contain your credentials. Finally, the end-to-end suite (`test/hostile.mjs`, `test/site-headers.mjs`, `test/offline.mjs`) runs in Chromium against mock provider servers; Firefox, Safari, mobile popup fallback, and live production runs on OpenRouter, Gemini, and Ollama remain unverified, and multimodal support covers image inputs and function calls without audio or `strict` JSON schemas.

Nothing in this six-part structure (top-level key custody, partitioned hidden iframe, `targetOrigin`-locked `opener[i].postMessage` handover, capability `MessagePort`, self-expiring storage grants, and single-endpoint call workers) is tied to language models; combining Port Authority's [introduce](https://port-authority.dev/patterns/introduce/) and [attenuate](https://port-authority.dev/patterns/attenuate/) patterns works the same way for signing keys or local agent bridges (and the [Pi Sandboxed VM Harness](/labs/browser-delivered-vms/pi-sandboxed-vm-harness/) lab swaps `sandbox.js` for a full offline Linux 7.x worker under the same zero-key constraint). Even with the static-host and kill-switch limits above, running the [Pi coding agent](https://port-authority.dev/pi/) against a real model with no key anywhere in the page shows what browsers can already enforce: a website only needs a revocable `MessagePort`, while the credential stays plaintext only inside a worker that can reach one URL.

If you want to break it, run the eight scenarios in the [Attack Lab](https://port-authority.dev/ai-router/attacks/) or inspect `sites/router/` and `sites/main/pi/` in the [Port Authority repository](https://github.com/PaulKinlan/port-authority).
