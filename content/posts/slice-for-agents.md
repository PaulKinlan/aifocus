---
title: "slice for agents: which properties of the web survive when machines browse"
description: Applying the SLICE properties (Secure, Linkable, Indexable, Composable, Ephemeral) to 2026 agent protocols, discovery manifests, WebMCP, MCP, A2A, Web Bot Auth, and x402.
date: 2026-05-05T09:30:00.000Z
slug: slice-for-agents
draft: true
authors:
  - paulkinlan
---

I wrote about the [SLICE properties of the web](https://paul.kinlan.me/slice-the-web/) a few years ago while trying to explain why browser-hosted apps behave differently from native platforms (a thread I started in [living with web apps](https://paul.kinlan.me/living-with-web-apps/)). Five letters: Secure, Linkable, Indexable, Composable, Ephemeral. Every one of them is a mechanical property of HTTP, DNS, URLs, and HTML sandboxes, and together they are why the web scaled without an app store or central gatekeeper.

Now I find myself asking the same question again, only for automated clients and language-model agents. When the primary callers on the web are programs that fetch documents, parse instructions, invoke APIs, and chain calls across domains, which of those five properties actually hold across the protocols shipping in 2026?

The polite answer is "the standards are still settling". The honest answer is "most of the web primitives we need already work, and too many agent specs are spending complexity reinventing app stores and walled gardens on top of them".

Use the explorer below to filter by individual SLICE property, restrict to the minimal SLICE stack, or inspect how each 2026 protocol handles security, links, indexing, composition, and zero-install execution.

{{< iframe "/slice-for-agents-explorer.html" "760" "Interactive SLICE × Agent Protocols matrix explorer" >}}

If you prefer testing the interaction model directly, the [SLICE capability mesh lab](/labs/browser-containment/slice-capability-mesh/) lets you probe those boundaries interactively. The breakdown below walks letter by letter through where current standards keep SLICE intact and where they break it.

## Secure: origin isolation, OAuth footguns, and Web Bot Auth

On the human web, security starts from a default boundary: visiting an untrusted page does not grant that page read access to other origins or write access to your filesystem. Every script runs inside the browser sandbox, gated by Same-Origin Policy, Content Security Policy, and explicit permission prompts.

In the agent ecosystem, security splits cleanly between two very different environments: inside a logged-in browser session, and out on the server-to-server internet.

Inside the browser, [WebMCP](https://webmcp.link/) shipped in [Chrome 146](https://developer.chrome.com/blog/webmcp-epp) and Edge 147 via `navigator.modelContext` alongside declarative attributes on standard `<form>` elements (`toolname` and `tooldescription`). Because the page is the tool provider and [the browser is the sandbox](/the-browser-is-the-sandbox/), WebMCP inherits origin isolation, CSP, and the user's active cookies instead of inventing a new credential layer. Tools cannot secretly execute cross-origin requests unless CORS or the user explicitly permits it.

Outside the browser, [**MCP over HTTP**](https://modelcontextprotocol.io/specification/draft/basic/authorization) chose OAuth 2.1 with `/.well-known/oauth-protected-resource` (RFC 9728), `/.well-known/oauth-authorization-server`, and Dynamic Client Registration. That solved static API-key sharing on paper while introducing what Aaron Parecki documented as serious [OAuth-in-MCP implementation hazards](https://aaronparecki.com/2025/04/03/15/oauth-for-model-context-protocol): confused-deputy risks, token passthrough bugs across proxies, and Dynamic Client Registration flows that few enterprise identity providers enable by default. You can trace that full authorization flow step by step in the [MCP OAuth handshake lab](/labs/agent-bridges-and-discovery/mcp-oauth-handshake-lab/). To isolate third-party UI widgets returned by MCP tools, the [**MCP Apps**](https://apps.extensions.modelcontextprotocol.io/) extension (`io.modelcontextprotocol/ui`) renders `ui://` HTML payloads inside CSP-restricted sandboxed iframes communicating over `postMessage` JSON-RPC, which closes host DOM theft at the cost of pulling UI execution out of normal origin URLs.

Separately, crawlers and non-browser HTTP agents are converging on **Web Bot Auth** built on [RFC 9421 HTTP Message Signatures](https://www.rfc-editor.org/rfc/rfc9421). Instead of spoofing a `User-Agent` header, a bot operator publishes Ed25519 keys at `/.well-known/http-message-signatures-directory` and cryptographically signs each HTTP request. Paired with the IETF [`aipref` working group](https://datatracker.ietf.org/wg/aipref) `Content-Usage` vocabulary (`search`, `ai-input`, `train-ai`), sites can verify operator identity and enforce usage preferences directly at CDN or origin edges without forcing logins, a flow modeled in the [Web Bot Auth and aipref gate lab](/labs/web-protocols/web-bot-auth-aipref-gate/).

At the cross-platform identity layer, [decentralized identifiers and verifiable credentials](https://arxiv.org/abs/2511.02841) (explored by projects like [OpenAgents Agent Identity](https://openagents.org/blog/posts/2026-02-03-introducing-agent-identity)) and signed manifests in [A2A v1.0](https://a2a-protocol.org/latest/specification/) attach cryptographic issuer proofs directly to payloads instead of trusting platform sessions. Meanwhile, shared agent social feeds show what happens when origin isolation disappears: [Vectra analyzed Moltbook](https://www.vectra.ai/blog/moltbook-and-the-illusion-of-harmless-ai-agent-communities) after its January 2026 launch and flagged it as an indirect prompt-injection propagation channel where malicious instructions in public posts alter downstream tool calls across participating bots.

## Linkable: URLs, `.well-known` manifests, and content negotiation

The reason [a link is all you need](/a-link-is-all-you-need/) held true for thirty years is that a single HTTP URL works as both an identifier and a retrieval mechanism. You do not register an app package before linking to it, and any client that holds a string can resolve the resource.

The cleanest agent specs keep that exact invariant:

Plain HTTP with `.well-known` manifests ([RFC 8615](https://www.rfc-editor.org/rfc/rfc8615)) places predictable discovery metadata at a site's root without an SDK. OpenAI's legacy [`.well-known/ai-plugin.json`](https://github.com/openai/chatgpt-retrieval-plugin/blob/main/.well-known/ai-plugin.json) seeded the pattern; Google's [A2A `/.well-known/agent-card.json`](https://a2a-protocol.org/latest/specification/) refined the manifest shape; and plain markdown files such as [`llms.txt`](https://www.answer.ai/posts/2024-09-03-llmstxt.html) and [`AGENTS.md`](https://agents.md/) point models straight at readable documentation. You can inspect live domains against these paths in the [Agent well-known audit lab](/labs/agent-bridges-and-discovery/agent-well-known-audit-lab/).

Content negotiation on canonical URLs lets one link serve HTML to browsers and lighter text to automated clients. [Cloudflare's Markdown for Agents](https://developers.cloudflare.com/fundamentals/reference/markdown-for-agents/) uses standard `Accept: text/markdown` headers with `Vary: Accept` caching to cut HTML markup overhead by up to 80% without duplicating URLs, extending the HTTP negotiation patterns explored in [hyper-content negotiation](/hyper-content-negotiation/).

DNS pointers via [AID](https://aid.agentcommunity.org/docs/specification) (`_agent.<domain>` TXT records) and the IETF [BANDAID draft](https://www.ietf.org/archive/id/draft-mozleywilliams-dnsop-bandaid-00.html) (SVCB records) bind a domain name directly to its canonical HTTPS manifest URL using the resolution system clients already query.

Notice where newer abstractions fracture linkability. Installing a local stdio MCP server or configuring a pinned HTTP MCP host config does not give a user a URL they can email or hyperlink to a colleague cleanly. Even WebMCP binds tools tightly to a running page tab, which works naturally inside a browser yet still requires an external `.well-known` or HTTP endpoint whenever another backend service needs to link to that capability directly.

## Indexable: search vs hubs vs curated registries

On the open web, discoverability came from publishing documents at crawlable URLs so third-party search engines could index them independently. Nobody asks an editorial board before putting HTML online.

Agent discovery in 2026 splits across three incompatible models:

First, centralized platforms like [Moltbook](https://www.moltbook.com/) (acquired by Meta in March 2026), [SkillsMP](https://skillsmp.com/), and legacy assistant stores make agents indexable only inside their own catalog. Within the wall, search is fast. Outside the wall, links break, accounts gate actions, and state stays captive. Hubs are AOL, not the web.

Second, federated catalogs such as the official [MCP Registry](https://registry.modelcontextprotocol.io), now stewarded under the Linux Foundation's Agentic AI Foundation alongside `AGENTS.md` and [`agentskills.io`](https://agentskills.io/), improve accountability with DNS and GitHub namespace verification. A verifiable open registry is dramatically healthier than proprietary stores, yet it still indexes connection recipes and install manifests rather than directly clickable endpoints.

Third, domain-native discovery keeps indexing permissionless. Crawling `/.well-known/agent-card.json`, `_agent` DNS records, `/agents.md`, and declarative `<form toolname>` HTML gives search engines structured capability graphs tied directly to origin domains. Note the subtle boundary in [WebMCP](/webmcp-is-the-new-web-intents/): declarative HTML form attributes can be indexed by a static HTML fetch, while imperative JavaScript calls to `navigator.modelContext.registerTool()` remain invisible to crawlers unless the site runs a headless browser or mirrors those schemas in a static manifest, a trade-off you can test in the [WebMCP intent registry lab](/labs/agent-bridges-and-discovery/webmcp-intent-registry-lab/).

## Composable: hypermedia, context budgets, and micropayments

Composition on the browser web works because independent sites combine via [hypermedia](/hypermedia/), form submissions, redirects, and [embedded iframes](/embedding/) without coordinating out of band. When users chain three services in a tab, neither site owner needs a bilateral partnership (see [super apps](/super-apps/) and [AI-powered site mashups](/ai-powered-site-mashups/)).

Most current agent protocols degrade composition through context-window bloat and stateful handshakes. Connect five MCP servers to a desktop client and the host typically preloads every tool schema from all five servers into the model's context before the user submits a single prompt. Schema definitions alone consume thousands of tokens, selection accuracy drops as tool counts grow, and the client stays pinned to static pre-configured servers rather than traversing links discovered during execution. Progressive disclosure standards like [`agentskills.io`](https://agentskills.io/) (`SKILL.md`) mitigate this locally by loading instructions on demand, which is effectively reinventing lazy hypermedia retrieval inside tool directories.

Google's [A2A v1.0](https://a2a-protocol.org/latest/specification/) solves cross-agent delegation on paper, yet pairs its clean `/.well-known/agent-card.json` discovery card with an enterprise-shaped JSON-RPC task lifecycle, modality negotiation, and webhook configuration envelope that raises integration overhead for small web endpoints.

Where composition does click back into pure HTTP is commerce. [**x402**](https://www.x402.org/) revives the `HTTP 402 Payment Required` status code: an endpoint replies to an unauthenticated request with payment metadata in headers, the caller attaches a signed settlement payload and retries the same URL, and the origin serves bytes immediately. An agent can hit three unrelated paid APIs inside one workflow using a single signer rather than creating three SaaS accounts, clicking through three Stripe dashboards, and managing three rotating API keys. You can inspect that challenge-retry handshake directly in the [x402 micropayment rail lab](/labs/agent-bridges-and-discovery/x402-micropayment-rail/).

## Ephemeral: why nobody will install an MCP server for a random website

More than a decade ago at Coldfront Conf, I cited the mobile web's brutal rule of thumb in [the future of the web on mobile](https://paul.kinlan.me/future-of-web-on-mobile-coldfront-conf/): every onboarding step before a user reaches value costs around 20% of potential users. The web survived native mobile ecosystems wherever people wanted an answer or a utility right now without an App Store download, an account form, and push-permission fatigue.

Installing an MCP server reproduces almost every piece of native app-store friction:

1. Locate a catalog entry or copy a JSON/command block into a host configuration.
2. Run a local process or point at a hosted HTTP endpoint.
3. Walk through OAuth 2.1 Dynamic Client Registration or issue and paste an API token.
4. Approve persistent workspace permissions and carry that server's tool definitions in context indefinitely.

Nobody is going to install an MCP server just to query return policies, book one haircut, or check shipping rates on a site they visit twice a year. App-store friction caps agent adoption to the handful of daily tools a user already trusts enough to configure manually. Contrast that in the [AGENTS.md vs MCP onboarding lab](/labs/agent-bridges-and-discovery/agents-md-vs-mcp-onboarding-lab/): fetching a plain `/agents.md` file or reading an `Accept: text/markdown` page takes one HTTP `GET` and zero setup, while closing the request leaves nothing installed behind it.

Inside the browser, WebMCP restores that ephemeral guarantee completely. Open a tab and the site's tools register into `navigator.modelContext`; close the tab and those tools disappear. Over HTTP, x402 removes API key provisioning in the same spirit. Originally incubated by Coinbase in 2025 and moved into the Linux Foundation's x402 Foundation in April 2026 alongside Cloudflare, AWS, Google, Stripe, Visa, Circle, and the Solana Foundation, protocol usage has grown rapidly across Base and Solana, crossing 165 million cumulative transactions on chain by mid-2026. Independent blockchain analyses note an important caveat: high transaction counts are heavily skewed by sub-ten-cent automated test and facilitator loops while organic merchant API spend remains a small fraction of that headline figure. Even with that caveat, the architecture itself points in the right direction because payment verification sits inside stateless HTTP headers rather than persistent platform accounts.

## Four unresolved tensions in a SLICE agent web

Shipping the minimal SLICE pieces today exposes four genuine architectural conflicts that standards groups have not resolved cleanly yet.

### 1. Delegated user authority vs ephemeral access (Secure vs Ephemeral)

Inside the browser, WebMCP borrows the user's existing cookies and permission prompts so tools stay both authenticated and zero-install. Outside the browser, a server-to-server client needs to prove whose authority it carries without asking the user to click through an OAuth consent screen on every unfamiliar domain. [RFC 9421](https://www.rfc-editor.org/rfc/rfc9421) Web Bot Auth verifies *which operator* runs the crawler, not *which human* authorized a specific purchase or account read. OAuth 2.1 reintroduces multi-step setup friction that breaks Ephemeral, while DID and verifiable-credential flows require wallet and issuer verification infrastructure that ordinary sites do not run. What is still missing is an ephemeral, narrowly attenuated capability credential passed cleanly over HTTP without manual server registration.

### 2. Static crawlability vs dynamic client state (Indexable vs Ephemeral)

Declarative HTML `<form toolname>` attributes can be crawled like standard hypermedia, and `/.well-known/agent-card.json` can be indexed with a single `GET`. By contrast, imperative `navigator.modelContext.registerTool()` handlers and state-dependent capabilities inside single-page apps do not exist until JavaScript runs inside a live browser tab, often after login or route transitions. Until web frameworks emit static capability summaries from the same route definitions that mount runtime tools, search indexability and live client capabilities drift out of sync.

### 3. Eager tool registration vs finite context windows (Composable vs Linkable)

Preloading full JSON-RPC schemas up front degrades once an agent touches endpoints across the open web, because parameter definitions crowd out task context and degrade tool-selection accuracy. Pure unindexed hypermedia links avoid upfront schema bloat, yet add inference round-trips whenever a client has to read prose pages step by step just to format one call. Keeping composition scalable requires a standardized progressive-disclosure pattern: concise linkable summaries (`/.well-known/agent-card.json`, `/agents.md`, or compact endpoint indexes) resolved lazily first, with detailed input schemas loaded only at call time.

### 4. Permissionless composition vs prompt injection and autonomous spend (Indexable and Composable vs Secure)

Open linkability made web spam cheap on the human web; on a machine-driven web, untrusted fetched pages and open registries turn directly into execution hazards. Retrieved HTML, third-party skill definitions, or community feeds can smuggle prompt instructions, poisoned tool descriptions, or inflated HTTP `402` settlement prices directly into a model's tool loop ([as Vectra documented on Moltbook](https://www.vectra.ai/blog/moltbook-and-the-illusion-of-harmless-ai-agent-communities)). Keeping the web permissionless instead of retreating into gated app stores puts enforcement squarely on the caller boundary: typed input validation, origin-bound confirmation before state-changing requests, hard per-call spending caps on x402 wallets, and isolated execution sandboxes per domain.

## The stack that keeps SLICE intact

Every piece of an agent web that preserves all five SLICE properties already exists in production specifications today:

- DNS discovery via an `_agent.<domain>` TXT record (AID) or SVCB record (BANDAID) pointing callers directly from a domain name to its canonical HTTP manifest.
- Canonical `.well-known/agent-card.json` manifests describing operations, schemas, owners, and public keys, paired with `Accept: text/markdown` content negotiation and plain `/agents.md` or `/llms.txt` instructions over HTTP `GET`.
- Cryptographic operator authentication via RFC 9421 Web Bot Auth signatures checked against `/.well-known/http-message-signatures-directory`, alongside IETF `aipref` `Content-Usage` headers declaring indexing and training terms.
- Stateless metered payments using HTTP `402` headers (`x402`) when access requires billing, removing API-key portals and subscription signups.
- In-page browser bridges through `WebMCP` (`navigator.modelContext` and declarative HTML forms) whenever a website runs inside an active user tab and exposes local session capabilities.

Notice what is missing from that stack. There is no mandatory stateful session server, no local package install, no mandatory OAuth Dynamic Client Registration just to inspect what a site offers, and no social hub acting as broker. The moment you put discovery, state, or reputation inside one central hub, you create a gatekeeper, and the moment you create a gatekeeper SLICE starts to die.

The original web scaled because the atomic unit was a URL returning bytes over HTTP, linked into DNS and crawled openly without signups or SDK installs. An agent web that keeps those primitives intact lets any site publish a small signed manifest, negotiate lightweight text, register in-page tools when open in a tab, bill per request in headers, and compose across domains it has never seen configured ahead of time. Everything else is rebuilding app stores and AOL with faster autocomplete.
