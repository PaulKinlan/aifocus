---
title: "in-browser LLM router without exposing API keys to every page"
seotitle: "Use your own LLM account on any website over MessagePort without exposing API keys"
slug: in-browser-ai-router
description: "How a site can isolate user API keys to LLMs via a dedicated browser origin behind CSP-locked Dedicated Workers and MessagePorts to run LLM based Chat and the Pi coding agent in the browser without exposing API keys to arbritraty websites"
date: 2026-12-03T22:00:00.000Z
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

There's a lot of mechanics happenging that I will explain later, but I really want to get the demo to you (note: due to Safari's lack of support for CSP on workers, it's barely tested there.)

{{< port-authority-demos >}}

The diagram below shows how the host page, hidden router iframe, popup window, workers, and model provider fit together. Press **Step through it** (or click any numbered marker) to trace the 13 hops from initial page load through encrypted key handover and a streamed prompt.

{{< iframe "/port-authority-flow.html" "680" "Port Authority AI Router architecture and 13-step data-flow diagram" >}}

The short version: the key is plaintext in JavaScript in only two places, the input field on `llmchannel.dev/#add` when you first save an account and the call worker while a request is in flight. Every other context holds either ciphertext with a non-extractable `CryptoKey`, or a `MessagePort`.
To see what a host site holds instead of an API key, start with the single [ES module import](https://github.com/PaulKinlan/port-authority/blob/main/sites/router/router.js) from the router origin:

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

The broader principle here is that one origin can project a familiar, stateful API surface directly into an embedding host over a `MessagePort`, without handing over credentials or inventing a bespoke postMessage protocol for every app. Rather than building another ad-hoc RPC layer, `router.js` dynamically loads [Hawser](https://port-authority.dev/comlink/), a [single-file `MessagePort` RPC library](https://github.com/PaulKinlan/port-authority/blob/main/sites/shared/hawser.js) inspired by Comlink that batches chained calls in one microtask, forwards `AbortSignal`s, cleans up async iterators via `Symbol.dispose` and `FinalizationRegistry`, blocks prototype-chain walks (`__proto__`, `constructor`, `prototype`), and raises `LinkClosedError` when the other context goes away. On the first `create()` call, `router.js` asks `frame-worker.js` for a `{ t: "api" }` sub-port where Hawser exposes `chatApi()` behind an explicit path allowlist:

```js
expose(
  chatApi((request, signal) => answer(request, budget, signal), () => (grant ? grant.model : null)),
  line.port1,
  { only: ["chat.completions.create"] },
);
```

Existing client code calls `ai.chat.completions.create()` with streaming, cancellation, images, or tool definitions just as it would against a standard SDK client, while authority stays on the router's side of the port. Because `expose()` restricts the proxy to `chat.completions.create` and blocks prototype walks, the host cannot widen the surface or inspect worker state. Because the user picked the model in `pick.html`, `chat.js` ignores whatever `model` field the host passes and stamps the real model onto the response, enforces hard request and token limits inside `frame-worker.js`, rejects unsupported options explicitly instead of dropping them silently, and never executes tools itself (returning `tool_calls` to the host and counting each round-trip against the grant).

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

In `frame-worker.js`, `lend()` creates a new `MessageChannel` backed by the same grant plus a per-port `{ left: n }` counter. Lent ports support `chat.completions.create()`, stop at zero requests, and cannot re-lend (`message.t === "lend" && !budget`) or wipe the host site's grant (`message.t === "forget" && !budget`). That is the exact mechanism powering the embedded Chat and Pi demos earlier in this post: `aifoc.us` holds the grant and lends a bounded `MessagePort` into `port-authority.dev/chat/embed/` and `port-authority.dev/pi/embed/`, or into a worker when an app needs background generation.

## Can the MessagePort be forged or MITM'd?

The first objection any web dev should raise is: the untrusted host page embeds `frame.html`, creates the initial `MessageChannel`, and calls `window.open()` for `pick.html`. It sits right in the middle of the setup, and it controls its own JavaScript realm before `router.js` ever loads. What stops a hostile site from monkey-patching `MessageChannel`, relaying the handshake, planting decoy iframes, forging grants or ports, spoofing another site's origin, or wiping its request counter? I have spent a lot of time thinking through this threat model, and the checks below are what the router currently relies on. Before anything like this should be trusted in production, it needs independent security review and cross-browser validation beyond my own test suite.

{{< aside >}}You can share storage, but I decided to skip <a href="https://privacycg.github.io/storage-access/">document.requestStorageAccess()</a> because a hidden iframe cannot get a user gesture for its permission prompt - I am paranoied about spoofing, and unpartitioned storage would expose every saved account to every embedded copy instead of isolating one scoped grant per host partition.{{</ aside >}}

First, why do the popup and hidden iframe have to talk across that boundary at all? Under [Client-Side Storage Partitioning](https://privacycg.github.io/storage-partitioning/) (whichc shipped in Chrome 115+, Firefox, and Safari), embedding `https://llmchannel.dev/frame.html` inside another site (such as `aifoc.us`) keys `localStorage`, [`IndexedDB`](https://w3c.github.io/IndexedDB/), the Cache API, `SharedWorker`, `BroadcastChannel`, and Service Workers by both the top-level site and the embedded origin. Top-level `pick.html` can read your saved accounts, while hidden `frame.html` persists across reloads inside the host site but starts with an empty partition (which needs to be filled).



[`window.postMessage()`](https://html.spec.whatwg.org/multipage/web-messaging.html#posting-messages) is not partitioned, so `pick.html` can hand a scoped grant straight to `frame.html`. To prevent the host page from sitting in the middle of that handover, Port Authority splits traffic across three strictly typed channels:

| Channel | Created by | Held by | Carries |
| :--- | :--- | :--- | :--- |
| **A. Site ↔ Iframe** | Host site (`openFrame()`) | Host site and `frame-worker.js` inside `frame.html` | Prompts and streamed replies |
| **B. Site ↔ Popup** | Host site (`connect()`) | Host site and `frame-worker.js` inside `pick.html` | Prompts and replies only in popup-fallback mode when no iframe answers |
| **C. Popup ↔ Iframe** | Router popup (`findFrame()`) | `pick.html` and `frame.html` | Verified host origin, ephemeral public key, grant, encrypted key copy, and `stop` command |

The core piece is that any port created or touched by the host page (Channel A or Channel B) is treated as untrusted. Even if a hostile page overrides `window.MessageChannel`, `MessagePort.prototype.postMessage`, `window.postMessage`, and `window.open` before importing `router.js` (which the [hostile-site test suite](https://github.com/PaulKinlan/port-authority/blob/main/test/hostile.mjs) and the live [Attack Lab](https://port-authority.dev/ai-router/attacks/) do), tapping those ports only logs the host's own prompts, streamed answers, and public state (`ready`, `model`, `left`). Credentials, grants, encrypted key blobs, and control commands never cross a host-created port.

To open Channel C without letting the host broker the introduction, `pick.js` creates the `MessageChannel` inside its own `llmchannel.dev` realm (where host monkey-patches do not exist) and relies on the narrow cross-origin `Window` surface defined in the [HTML Standard (`CrossOriginProperties`)](https://html.spec.whatwg.org/multipage/nav-history-apis.html#crossoriginproperties-(-o-)): although reading `window.opener` DOM or storage throws `SecurityError`, `opener.length` and indexed frames `opener[i]` remain exposed for `postMessage()`:

```js
// pick.js: findFrame()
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

I didn't realise that this was possible at all until working on this with my LLM, but it allows the `llmchannel.dev` to talk to the `llmchannel.dev` iframe embedded in the host page directly. It relies on two browser features to block decoy iframes and relay attacks.

1. Pinning `targetOrigin` to `location.origin` (`https://llmchannel.dev`) forces the browser to verify each frame's real origin before delivering the message or transferring `line.port2`. If the hostile page plants decoy iframes ahead of the real one (a same-origin `srcdoc` frame, a `data:` frame, or even `<iframe sandbox="allow-scripts" src="https://llmchannel.dev/frame.html">`, which has an opaque `"null"` origin without `allow-same-origin`), the browser drops the message and `port2` for every decoy. 
2. Transferring a `MessagePort` moves ownership rather than copying it: `line.port2` is neutered in `pick.html` and delivered directly to the genuine `llmchannel.dev` iframe. Neither end ever passes through the host page, and Same-Origin Policy throws `SecurityError` if the host tries to read `contentDocument`, read storage, attach `message` listeners, or overwrite `postMessage` on either the iframe or the `window.open()` popup handle. If no genuine router iframe replies within 2,500 ms (for instance because the host sets `frame-src 'none'`), `pick.js` falls back to Channel B, posting `{ router: "picker-ready" }` to `opener` and keeping the popup open while prompts run.

Without this, I can't think of a way to securely transport the `MessagePort` in a way that can show there is no interception or relaying of the messages.

To check against port and message forgery, the router enforces three separate boundaries. On `frame.html`, `frame.js` ignores any `{ router: "picker" }` whose browser-stamped `event.origin` is not `location.origin`, and accepts at most one `{ router: "hello" }` handshake (`if (site) return;`), so a hostile page should not be able to spoof the popup or attach a second channel. Inside `frame-worker.js`, privileged control messages (`init`, `grant`, `current`, `caller`, `stop`) are handled only on the worker's direct `onmessage` channel from `host.js`; untrusted site ports run inside `serve(port, budget)`, which dispatches only `prompt`, `state`, `api`, and (for non-lent ports) `lend` and `forget`. Posting `{ t: "grant" }` or `{ t: "stop" }` down a host port or lent sub-port hits no handler and changes nothing.

To guard against origin spoofing and nested origin-borrowing, the router refuses to trust any self-reported name. `frame.js` records `site = event.origin` directly from the browser-stamped hello, refuses nested frames (`if (parent !== top) return;`), sends that verified `site` to `pick.html` over Channel C, and checks `data.grant.site === site` before accepting a grant. `pick.js` independently checks `opener !== opener.top` and rejects sandboxed or non-`http(s):` openers (`origin === "null"`), and in Channel B popup fallback reads `event.origin` straight from `event.source === opener`. A hostile page should not be able to claim to be `https://bank.example` or embed a trusted site inside an iframe to trigger a consent popup under that trusted site's name.

If you find a bypass that slips past these checks, I want to know about it.

## Hardening the key inside the router origin

Because of key partioning for localStorage *and* because I don't want to keep the Router picker open, we have to transport keys to the nested iframe. 
Once `pick.html` has a browser-authenticated Channel C port to `frame.html`, the remaining problem is moving and using the API key inside `llmchannel.dev` itself with as small an exposure surface as the browser allows. In the router's [account store](https://github.com/PaulKinlan/port-authority/blob/main/sites/router/store.js), non-secret account metadata (`id`, `provider`, `label`, `models`, and the last four key characters `ends`) sits in `localStorage` under `router.accounts` so new accounts trigger `storage` events in open popups, while each API key is encrypted in `IndexedDB` (`router-accounts` / `secrets`) with a per-account 256-bit `AES-GCM` `CryptoKey` created with `extractable: false` and usages `["encrypt", "decrypt", "wrapKey", "unwrapKey"]`.

When `frame.js` answers Channel C, [`seal.js`](https://github.com/PaulKinlan/port-authority/blob/main/sites/router/seal.js) `offer()` creates an ephemeral non-extractable `ECDH` `P-256` key pair and sends only the exported JWK public key (`pub`) to `pick.html`. Clicking **Allow** calls `reseal(pub, secret)`:

```js
// seal.js: reseal()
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

Because `HMAC` accepts arbitrary raw key lengths, `unwrapKey()` followed by `wrapKey()` re-encrypts the API key from top-level storage to the iframe's ephemeral ECDH-derived key inside Web Crypto without surfacing a JavaScript string or `ArrayBuffer` in the popup. In `host.js`, `mine.open(grant.sealed.from)` derives a non-extractable `AES-GCM` `CryptoKey` restricted to `["decrypt"]` and hands it alongside `{ iv, data }` to `frame-worker.js`, which stores the record in partitioned `IndexedDB` (`router` / `grants`, keyed by `site`). Although Web Crypto wrapping keeps raw keys out of IndexedDB exports, `postMessage` payloads, and `frame.js` / `frame-worker.js` memory, it does not stop XSS on `llmchannel.dev` itself because `wrapKey()` requires `extractable: true` on the transient `inside` handle.

Because `frame.html`, `pick.html`, and `frame-worker.js` are all served with `connect-src 'none'`, none of the contexts holding the grant can contact a provider API. Decryption and outbound HTTPS requests move to a separate [Dedicated Worker per provider](https://github.com/PaulKinlan/port-authority/blob/main/sites/router/call-worker.js) at `/call-worker/<provider>.js`. Under [W3C Content Security Policy Level 3](https://w3c.github.io/webappsec-csp/), a Worker takes the `Content-Security-Policy` header from its own script response rather than inheriting the spawning document's policy (note, this doesn't work in Safari :shrug:):

```http
Content-Security-Policy: default-src 'none'; script-src 'self'; connect-src https://api.anthropic.com/v1/messages
```

Each provider in [the router's endpoint map](https://github.com/PaulKinlan/port-authority/blob/main/src/worker.js) gets its own single-endpoint route:

| Route | Allowed `connect-src` endpoint |
| :--- | :--- |
| `/call-worker/anthropic.js` | `https://api.anthropic.com/v1/messages` |
| `/call-worker/openai.js` | `https://api.openai.com/v1/chat/completions` |
| `/call-worker/openrouter.js` | `https://openrouter.ai/api/v1/chat/completions` |
| `/call-worker/gemini.js` | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` |
| `/call-worker/ollama.js` | `http://localhost:11434/v1/chat/completions` |

Unlike an HTML document, `new Worker()` has no DOM, no `location.href` navigation, no `<form>`, and no `<img>` or `<link>` elements to leak data through navigations or subresources. When you switch from Anthropic to OpenAI, `host.js` drains active requests, terminates `/call-worker/anthropic.js`, and spawns `/call-worker/openai.js`. Because CSP `connect-src` still leaves gaps around preloads, DNS prefetch, WebRTC, and WebTransport on HTML contexts, `src/worker.js` (`routerConnectionAllowlist()`) also emits Chrome's draft [WICG `Connection-Allowlist`](https://github.com/WICG/connection-allowlists) header ([spec](https://wicg.github.io/connection-allowlists/)) to lock down all network traffic with the exception of the call to the LLM.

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

If CSP holds, that `fetch()` fires a `securitypolicyviolation` event whose `originalPolicy` must match `callWorkerPolicy(provider)`. If the browser skips worker CSP, `src/worker.js` returns `204 No Content` immediately so the worker replies `{ t: "unfit" }` right away, and we fall back to a hidden `/call/<provider>` iframe using the `connect-src` plus `base-uri 'none'; form-action 'none'` to keep things locked down.

So far all we have been building is a simple chat interface. I wanted to really push this model and see if we can build a coding agent using the same `MessagePort` method across multi-turn tool calls, file edits, and untrusted code execution, where a typical local setup leaves an API key in an environment variable that any executed code can read.

WEll.... It turns out that you can. [`port-authority.dev/pi/`](https://port-authority.dev/pi/) runs that loop in the browser with zero API keys anywhere in the port-authority site
Pi's agent loop comes from my favourite harness, [`pi`](https://github.com/earendil-works/pi) and it adds in `createRouterStreamFn()` from `sites/main/pi/router-stream.js`:

```js
// sites/main/pi/app.js: bootPiSdk()
agent = new core.Agent({
  initialState: { 
    systemPrompt: DEFAULT_SYSTEM_PROMPT, 
    model: routerModelObject(), 
    thinkingLevel: "off",
    tools, 
    messages: []
  },
  streamFn: createRouterStreamFn(
    () => ai, 
    piAi.createAssistantMessageEventStream
  ),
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
// This is the Hawser proxy over the channel
const routerStream = await ai.chat.completions.create(body, createOptions);
```
The nice thing is that LLM execution, context and the tool calling are run on two different origins. For example, the three storage backends are managed with one interface: an [Origin Private File System](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) workspace (`pi-harness-v1`), an in-memory fallback, and a local folder opened with [`showDirectoryPicker({ mode: "readwrite" })`](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker) and are managed in the host client (not `llmchannel.dev`), and it's the same for the execution of the seven `AgentTool`s (`ls`, `read`, `edit`, `write`, `grep`, `delete`, and `run_js`).
Going one step futher, you can even run untrusted code (via `run_js`) inside a temporary `<iframe sandbox="allow-scripts">` with no `allow-same-origin` and CSP `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'`, denying network access, cookies, DOM access, and OPFS. 

I think this is a pretty fun model, and I was very happy to see it all work without changing the pure channel API and semantics provided by `llmchannel.dev`.

Overall I am very happy with how this turned out and I think it's an area taht we should explore more. What turned out as a passion project has turned into something that might be an interesting way to provide access to secrets and enable more seamless access to 3P APIs without every site requering access directly. It reminds me of my "[Off by default web"](https://paul.kinlan.me/the-off-by-default-web/) post where I posited that we should work from the principle of least permission and not allow direct access to dangerous APIs, instread maybe only allow one site we trust to have access.

You may have got here and asked: "Why all this complexity with the iframe?" and it's a great question. The simplest and likely more secure option is to just always keep the `llmchannel.dev` window open. It's certainly a lot less surface area, there is no need to transport the keys to get around the origin partioning of localStorage data. The answer for me was: I don't think people want a window just hanging around all the time. That being said, I might move back to that model.

Going forwards I want to explore capabilties that an LLM router in the browser might be able to do. For example, because `llmchannel.dev` is the single route to the LLM we could check each message to see if keys are exposed, or we could add better accounting, or we could add in cost-based or latencny-based routing like OpenRouter does. The browser is our oyster it seems.
