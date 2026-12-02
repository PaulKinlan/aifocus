// Interactive data-flow and trust-boundary walkthrough for the Port Authority
// AI Router and the Pi coding agent harness (port-authority.dev/pi/).
// Embedded by content/posts/port-authority-ai-router.md via the iframe shortcode.
// All DOM is built with createElement/textContent: no markup strings, no inline
// styles, no inline handlers. Symbols cited here come from
// github.com/PaulKinlan/port-authority (sites/router/, sites/main/pi/, src/worker.js).
(() => {
  "use strict";

  const NODES = {
    host: { name: "Host page + router.js", desc: "The site that requests model output. `connect()` embeds the hidden router frame and keeps one end of a `MessageChannel`. It never receives the API key, the ciphertext, or the grant record.", key: "NO", prompt: "YES", primitive: "Same-origin policy: the router frame and popup are cross-origin to this page" },
    agent: { name: "Pi agent loop", desc: "`@mariozechner/pi-agent-core@0.73.1` loaded from esm.sh. It runs the turn loop and tool dispatch inside the host page and holds no credentials.", key: "NO", prompt: "YES", primitive: "Same-origin page context; model access only through a `MessagePort`" },
    rstream: { name: "Stream bridge", desc: "`sites/main/pi/router-stream.js`: `createRouterStreamFn()` and `piContextToOpenAI()` translate between the Pi `StreamFn` contract and `ai.chat.completions.create()`. Zero network calls happen here.", key: "NO", prompt: "YES", primitive: "In-page module; the only egress is the router `MessagePort`" },
    tools: { name: "Coding tools", desc: "`sites/main/pi/tools.js`: seven tools (`ls`, `read`, `edit`, `write`, `grep`, `delete`, `run_js`) defined with plain JSON Schema parameters.", key: "NO", prompt: "NO", primitive: "Tool arguments only; `normalizePath()` blocks absolute paths and `..`" },
    workspace: { name: "Workspace files", desc: "`sites/main/pi/workspace.js`: OPFS directory `pi-harness-v1` seeded with the Pocket Storefront starter, an in-memory fallback, or a folder opened with `showDirectoryPicker({ mode: \"readwrite\" })`.", key: "NO", prompt: "NO", primitive: "Origin private file system / File System Access permission" },
    sandbox: { name: "JS sandbox iframe", desc: "`runInSandbox()` and `buildPreviewSrcdoc()` in `sites/main/pi/sandbox.js` run code in an `<iframe sandbox=\"allow-scripts\">` (opaque origin) whose CSP starts with `default-src 'none'`.", key: "NO", prompt: "NO", primitive: "Iframe sandbox without `allow-same-origin` + CSP `default-src 'none'`" },
    pick: { name: "Router popup", desc: "`pick.html` on `llmchannel.dev`, opened top-level by `ai.choose()`. It shows the browser-verified host origin, lists accounts, and re-wraps the key with `seal.js`. It has no API key input field.", key: "NO", prompt: "NO", primitive: "Top-level browsing context with unpartitioned storage" },
    store: { name: "Encrypted account store", desc: "`store.js`: account metadata in `localStorage` (`router.accounts`), the key encrypted in IndexedDB (`router-accounts` / `secrets`) under a per-account non-extractable AES-GCM 256-bit `CryptoKey`.", key: "NO", prompt: "NO", primitive: "Same-origin storage + non-extractable `CryptoKey`" },
    frame: { name: "Hidden router frame", desc: "`frame.html` + `frame.js` + `host.js`, embedded per host site. Records `site` from `event.origin`, derives the decrypt-only key, starts `frame-worker.js` and the call worker. Served with `connect-src 'none'`.", key: "NO", prompt: "NO", primitive: "Browser-stamped `event.origin` + CSP `connect-src 'none'`" },
    fworker: { name: "Router worker", desc: "`frame-worker.js`: every prompt from every surface (`ai.prompt()`, `chat.completions.create()`, lent ports) passes through `answer(request, budget, signal)`. It holds ciphertext and a decrypt key but has no code that opens them.", key: "NO", prompt: "YES", primitive: "Dedicated Worker with `connect-src 'none'`" },
    grant: { name: "Site grant", desc: "IndexedDB database `router`, store `grants`, keyed by `site`, inside the host site's storage partition: request cap, day limit, counters, ciphertext, and a non-extractable `[\"decrypt\"]` `CryptoKey`.", key: "NO", prompt: "NO", primitive: "Storage partitioning keyed by top-level site" },
    callworker: { name: "Call worker", desc: "`/call-worker/<provider>.js` (`call-worker.js` + `calling.js`). The only place the key is plaintext, only while a request is in flight. No DOM, no navigation, one allowed endpoint.", key: "IN-FLIGHT ONLY", prompt: "YES", primitive: "Worker CSP `connect-src <one URL>` + `Connection-Allowlist`" },
    quiet: { name: "No-op service worker", desc: "`quiet.js`, registered by `keep.js` for scope `/call-worker/` with CSP `default-src 'none'`. It has install and activate listeners only, and no `fetch` handler.", key: "NO", prompt: "NO", primitive: "Service Worker scope with no fetch handler" },
    provider: { name: "Cloud provider API", desc: "One endpoint per provider in `ROUTER_ENDPOINTS` (`src/worker.js`), for example `https://api.anthropic.com/v1/messages`. The provider issued the key and receives it on each request.", key: "IN-FLIGHT ONLY", prompt: "YES", primitive: "CORS on the provider + the caller's `connect-src`" },
    local: { name: "Local model", desc: "Chrome's on-device `LanguageModel` runs in the router frame window (provider `builtin`, via `host.js`), or Ollama via `/call-worker/ollama.js` pinned to `http://localhost:11434/v1/chat/completions`.", key: "NO", prompt: "YES", primitive: "`allow=\"language-model\"` on the frame / localhost-only `connect-src`" },
  };

  const S = (node, from, title, body, crosses, key, keyNote, prompt, promptNote, primitive, status) =>
    ({ node, from, title, body, crosses, key, keyNote, prompt, promptNote, primitive, status: status || "implemented" });

  const SCENARIOS = {
    grant: [
      S("frame", "host", "Embed the hidden router frame",
        "`connect()` in `router.js` appends `frame.html` with `allow=\"language-model\"` and `referrerPolicy=\"no-referrer\"`. `frame.js` accepts one `{ router: \"hello\" }` where `event.source === parent && parent === top`, and records `site = event.origin` from the browser, not from page data.",
        "`port2` of a new `MessageChannel` (Channel A), posted with `targetOrigin` pinned to the router origin",
        "NO", "No account exists in this partition yet", "NO", "Nothing has been sent", "`postMessage` `targetOrigin` + browser-stamped `event.origin`"),
      S("pick", "host", "Open the router popup on a user gesture",
        "`ai.choose()` must run inside a click handler. `pick.html` loads as a top-level document on `llmchannel.dev`, so it can read the router's unpartitioned storage. The host page holds a cross-origin `WindowProxy` and cannot read the popup's DOM, storage, or `location.href`.",
        "A top-level `window.open()` navigation to `pick.html`",
        "NO", "", "NO", "", "User activation + top-level browsing context"),
      S("store", "pick", "Read saved accounts",
        "Metadata (`id`, `provider`, `label`, `models`, last four characters `ends`) comes from `localStorage`. The key itself stays encrypted in IndexedDB with a random 12-byte IV.",
        "Same-origin reads of `router.accounts` and the `{ sealed, key }` record from `secretOf()`",
        "NO", "Ciphertext plus a non-extractable AES-GCM key", "NO", "", "Non-extractable `CryptoKey` in IndexedDB"),
      S("frame", "pick", "Find the real router frame (Channel C)",
        "`findFrame()` in `pick.js` walks `opener.length` and posts to each `opener[i]`. The browser drops the message and the port for every frame that is not on `https://llmchannel.dev`, including same-origin inline-document decoys, opaque `data:` frames, and sandboxed copies of `frame.html`.",
        "`{ router: \"picker\" }` plus a fresh `MessagePort`, via `opener[i].postMessage(msg, location.origin, [port2])`",
        "NO", "", "NO", "", "HTML `CrossOriginProperties` + `targetOrigin` filtering"),
      S("pick", "frame", "Frame replies with the verified site and an ephemeral public key",
        "`frame.js` checks `event.origin === location.origin` before accepting the port. `seal.js` `offer()` generates a non-extractable ECDH P-256 key pair and exports only the public JWK. A host page that forges a picker message carries its own origin and is discarded.",
        "`{ t: \"site\", site, current, pub }`",
        "NO", "", "NO", "", "`event.origin` check + ephemeral ECDH key pair"),
      S("pick", null, "Re-wrap the key inside Web Crypto",
        "When you click Allow, `reseal(pub, secret)` unwraps the stored key into an HMAC handle (HMAC accepts any key length) and wraps it again to an AES-GCM key derived with ECDH from the frame's public key. Popup JavaScript never holds the key as a string or `ArrayBuffer`.",
        "Nothing leaves the popup during this step",
        "NO", "Bytes stay inside the Web Crypto engine", "NO", "", "`SubtleCrypto.unwrapKey()` / `wrapKey()` + ECDH `deriveKey()`"),
      S("frame", "pick", "Send the grant over Channel C",
        "The grant carries the chosen account, model, request cap and day limit. Channel C was created by the popup and delivered only to a verified router frame, so the host page cannot observe it.",
        "Grant metadata and `sealed: { from, iv, data }`",
        "NO", "Ciphertext encrypted to the frame's ephemeral key", "NO", "", "Transferred `MessagePort` bound once to a verified origin"),
      S("grant", "frame", "Store a decrypt-only grant in the site's partition",
        "`host.js` `setGrant()` calls `mine.open(grant.sealed.from)`, which derives a non-extractable AES-GCM key with usages `[\"decrypt\"]`. `frame-worker.js` stores it with the ciphertext. The host page then sees `ai.ready === true` and a model description, never the grant record.",
        "`{ ...grant, sealed: { iv, data }, key: opens }` into IndexedDB `router` / `grants`",
        "NO", "", "NO", "", "Storage partitioning + non-extractable `CryptoKey`"),
    ],
    chat: [
      S("fworker", "host", "A prompt enters Channel A",
        "`port-authority.dev/chat/` has no backend and no built-in key. It holds a `MessagePort` into the router frame. On first use `router.js` asks for a `{ t: \"api\" }` sub-port, and `frame-worker.js` exposes `chatApi()` with Hawser. `chat.js` ignores the request's `model` field.",
        "`ai.chat.completions.create({ messages, stream: true }, { signal })`",
        "NO", "", "YES", "The host authored it", "`MessagePort` capability + Hawser `only: [\"chat.completions.create\"]`"),
      S("grant", "fworker", "Count the request atomically",
        "`grants.js` `change(site, fn)` reads the grant, checks `stateOf(kept) === \"active\"` (expiry and `used >= requests`), increments `used`, and writes back in one `readwrite` transaction. An expired or used-up grant is deleted with its decrypt key and sibling frames are told on `BroadcastChannel(\"router.grant:\" + site)`.",
        "One IndexedDB `readwrite` transaction",
        "NO", "", "NO", "The grant store holds counters, not messages", "IndexedDB transaction serialization"),
      S("callworker", "fworker", "Hand ciphertext and prompt to the call worker",
        "The call worker was started by `host.js` through `caller.js` when the grant's provider was chosen. `askOver()` sends the request on a fresh reply port. `frame-worker.js` passes the encrypted key and the key that opens it together, and has no code that opens it.",
        "`{ account: { provider, model, sealed, opens }, ask }`",
        "NO", "Still encrypted in transit", "YES", "", "Structured clone of a non-extractable `CryptoKey`"),
      S("callworker", null, "Decrypt inside a DOM-less, single-endpoint worker",
        "`calling.js` runs `unseal(account.opens, account.sealed)`. Before accepting any port, `call-worker.js` fetches `/csp-self-check-expected-to-be-blocked` and requires a `securitypolicyviolation` whose `originalPolicy` matches `callWorkerPolicy(provider)`. If not, it posts `{ t: \"unfit\" }` and `caller.js` falls back to the `/call/<provider>` iframe.",
        "Nothing crosses; the key string exists in worker memory for this request",
        "IN-FLIGHT ONLY", "", "YES", "", "Worker CSP `default-src 'none'; script-src 'self'; connect-src <one URL>` + `Connection-Allowlist: (response-origin \"<URL>\")`"),
      S("quiet", "callworker", "No service worker sees the request",
        "The worker's outbound `fetch()` falls under `quiet.js`, whose scope is `/call-worker/`. With no `fetch` handler registered, the browser skips Service Worker dispatch, so the caching `sw.js` never receives the request headers. `caller.js` waits for `quiet.js` to activate before spawning a call worker.",
        "Nothing; the request bypasses Service Worker script entirely",
        "NO", "", "NO", "", "Service Worker scope + absent `fetch` handler"),
      S("provider", "callworker", "One request to one endpoint",
        "`providers.js` sends `x-api-key` with `anthropic-dangerous-direct-browser-access: true` for Anthropic, or `Authorization: Bearer` for OpenAI-compatible APIs. The browser blocks any other destination before a connection opens.",
        "HTTPS request with the key header and the messages",
        "IN-FLIGHT ONLY", "In the request header", "YES", "", "CSP `connect-src` (single URL) + provider CORS"),
      S("host", "provider", "Stream back to the page",
        "Provider chunks become `{ t: \"text\" }` or `{ t: \"tool\" }` messages, then OpenAI-shaped `chat.completion.chunk` objects on the reply port. Cancelling sends `{ t: \"cancel\" }`, which aborts the upstream fetch. Token usage is added to the grant (`tokensIn`, `tokensOut`) by a second `change()`.",
        "Completion text and usage over a per-request reply `MessageChannel`",
        "NO", "", "YES", "The page sees its own prompt and the output", "Per-request `MessageChannel`"),
    ],
    pi: [
      S("agent", "host", "Boot the agent with no credentials",
        "`pi/app.js` imports `pi-agent-core` and `pi-ai` 0.73.1 from esm.sh, calls `connect()` from the router, and builds `new core.Agent({ streamFn: createRouterStreamFn(() => ai, piAi.createAssistantMessageEventStream), beforeToolCall })`. There is no key field anywhere in `/pi/`.",
        "A reference to `ai`, which wraps the router `MessagePort`",
        "NO", "The page stores no credentials", "YES", "", "Capability `MessagePort` instead of a bearer string"),
      S("rstream", "agent", "Convert agent context to Chat Completions",
        "`piContextToOpenAI(context)` maps the system prompt, user text and images, assistant `tool_calls` (with Gemini `extra_content.google.thought_signature`), and `toolResult` messages to `role: \"tool\"`. Tool definitions pass through as JSON Schema. `max_completion_tokens` is capped at 4000.",
        "The agent `Context` snapshot (in-page call)",
        "NO", "", "YES", "", "In-page module call"),
      S("fworker", "rstream", "One agent turn = one router request",
        "`ai.chat.completions.create(body, { signal })` with `stream: true`, `stream_options.include_usage` and `tool_choice: \"auto\"`. The `AbortSignal` crosses the port, so Stop cancels the upstream fetch. From here the path matches the Zero-key chat scenario: atomic count, call worker, provider.",
        "Chat Completions body over Channel A",
        "NO", "", "YES", "", "`MessagePort` + `AbortSignal` forwarding (Hawser)"),
      S("rstream", "provider", "The model returns tool calls; the router runs none",
        "The router returns `finish_reason: \"tool_calls\"` and never executes a function. `createRouterStreamFn` assembles tool calls by index and id, emits `toolcall_start` / `toolcall_delta` / `toolcall_end`, keeps each `thought_signature`, and maps the stop reason to `toolUse`. Per the `StreamFn` contract it never throws: failures become `{ type: \"error\", reason }` events.",
        "Streamed `delta.tool_calls` chunks, relayed through the call worker and router worker",
        "NO", "", "YES", "", "Router contract: tool calls are returned, not executed"),
      S("tools", "agent", "Approval gate before writes",
        "`beforeToolCall` runs `maybeRequestApproval()`. With Ask before edits enabled (it is switched on automatically when a local folder is mounted), `write`, `edit` and `delete` wait for Approve or Deny; Deny returns `{ block: true, reason }` to the model. Steer and Follow-up queue messages with `agent.steer()` and `agent.followUp()`.",
        "Tool name and arguments",
        "NO", "", "NO", "Tool arguments only", "Explicit user decision in the page UI"),
      S("workspace", "tools", "File tools act on the browser workspace",
        "`ls`, `read`, `edit` (unique `oldText` match), `write`, `grep` (up to 80 matches) and `delete` run against OPFS (`navigator.storage.getDirectory()`, folder `pi-harness-v1`) or a `FileSystemDirectoryHandle`. `normalizePath()` rejects absolute paths, backslashes, null bytes and `..`.",
        "Workspace-relative paths and file text",
        "NO", "", "NO", "", "Origin private file system / File System Access permission"),
      S("sandbox", "tools", "run_js executes code in an opaque iframe",
        "`runInSandbox(code, files, { entryPath, signal })` creates a hidden `<iframe sandbox=\"allow-scripts\">` from an inline HTML document with CSP `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'`. `rewriteEsmToFactoryBody()` turns workspace ES module imports into async factories, so there are no network or `blob:` script URLs.",
        "Code and a snapshot of workspace files via `postMessage({ t: \"run\" }, \"*\", [port2])`",
        "NO", "", "NO", "", "Iframe sandbox (opaque origin) + CSP `default-src 'none'`"),
      S("tools", "sandbox", "stdout returns over a one-shot port",
        "The sandbox posts `{ ok, stdout, stderr, result }` once on the transferred port. Logs are capped at 64 KiB, runs time out after 5000 ms by default, and the iframe is removed after each run.",
        "`{ ok, stdout, stderr, result }` over a one-shot `MessageChannel`",
        "NO", "", "NO", "", "Transferred `MessagePort` + iframe removal"),
      S("rstream", "agent", "The next turn carries results and signatures",
        "Tool results become `role: \"tool\"` messages with `tool_call_id`. Assistant tool calls are replayed with their `thought_signature`, which Gemini requires on multi-turn tool use. Partial tool calls from errored or aborted turns are dropped so the history never contains a call without a result.",
        "Updated `Context` → next `chat.completions.create()`",
        "NO", "", "YES", "", "Same `MessagePort`; each turn counts against the grant"),
    ],
    proxy: [
      S("fworker", "host", "Every surface funnels into one function",
        "`ai.prompt()`, `ai.chat.completions.create()`, Pi turns and lent sub-ports all reach `answer(request, budget, signal)` in `frame-worker.js` before any byte leaves for `/call-worker/`. This worker runs on the router origin, which you chose, not on the host site.",
        "Messages, tool definitions and tool results from the host page",
        "NO", "", "YES", "The choke point sees full request content", "`MessagePort` into a router-origin Dedicated Worker"),
      S("grant", "fworker", "Controls that exist today",
        "Lent ports carry an independent `{ left: n }` budget and cannot re-lend or call `forget`. The grant enforces a request cap and day limit atomically, and records `tokensIn` / `tokensOut` per site after each stream.",
        "Counters in one IndexedDB transaction",
        "NO", "", "NO", "", "IndexedDB transaction + per-port budget"),
      S("fworker", null, "Outbound PII, secret and canary checks",
        "A hook before `askOver()` could scan `wanted.messages` for API-key patterns, email addresses, card numbers or planted canary strings, then block, redact, or ask you in the popup. The host page cannot skip it, because it has no other route to the provider.",
        "Nothing leaves until the check passes",
        "NO", "", "YES", "", "Single egress path through `frame-worker.js`", "proposed"),
      S("fworker", null, "Indirect prompt-injection filtering",
        "Tool results (`role: \"tool\"`) and pasted content are where injected instructions arrive. The router could tag or quarantine instruction-like text in those messages, or refuse tool definitions that request exfiltration-shaped arguments, before the model sees them.",
        "Nothing leaves until the filter passes",
        "NO", "", "YES", "", "Same choke point; policy owned by the router origin", "proposed"),
      S("local", "fworker", "Local or cloud routing per request",
        "Today the provider is fixed per grant: `builtin` routes to Chrome's `LanguageModel` in the frame window, Ollama goes through a localhost-only call worker. A per-request policy could keep sensitive or simple prompts on-device and send the rest to a cloud model.",
        "The prompt, to a model that never leaves the device",
        "NO", "No key needed for local models", "YES", "", "`allow=\"language-model\"` / localhost-only `connect-src`", "proposed"),
      S("callworker", "fworker", "Only checked requests reach egress",
        "Requests that pass go to the call worker as in the Zero-key chat scenario. The provider sees the redacted or approved request; the host site never sees the key, and the key never sees an unchecked request.",
        "`{ account, ask }` after policy checks",
        "IN-FLIGHT ONLY", "Only inside the call worker", "YES", "", "Worker CSP single endpoint + `Connection-Allowlist`"),
      S("pick", "fworker", "Cross-site budgets and local audit logs",
        "Grants live in per-site partitions, so `frame-worker.js` cannot total spend across sites by itself. The popup already keeps `router.allowed` as a last-seen log; a cross-site budget or audit view would need the popup (top-level storage) to collect counts when it opens, with no server involved.",
        "Per-site counters, collected when the popup opens",
        "NO", "", "NO", "Counts and origins, not message text", "Top-level router storage; storage partitioning limits aggregation", "proposed"),
    ],
  };

  const LABELS = { grant: "Grant handshake", chat: "Zero-key chat", pi: "Pi coding agent", proxy: "Client-side proxy" };

  // Render text where `backticks` mark code spans, without parsing markup.
  function rich(parent, text) {
    const parts = String(text).split("`");
    parts.forEach((part, i) => {
      if (!part) return;
      if (i % 2 === 1) {
        const code = document.createElement("code");
        code.textContent = part;
        parent.append(code);
      } else {
        parent.append(document.createTextNode(part));
      }
    });
    return parent;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) rich(node, text);
    return node;
  }

  function chip(label, value, note, tone) {
    const box = el("div", "chip");
    if (tone) box.dataset.tone = tone;
    box.append(el("span", "chip-label", label));
    const val = el("span", "chip-value", value);
    box.append(val);
    if (note) box.append(document.createTextNode(" — "), rich(document.createElement("span"), note));
    return box;
  }

  const keyTone = (v) => (v === "NO" ? "ok" : "warn");
  const promptTone = (v) => (v === "NO" ? "ok" : undefined);

  function init() {
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    const nodeButtons = Array.from(document.querySelectorAll(".node[data-node]"));
    const diagram = document.getElementById("diagram");
    const panel = document.getElementById("panel");
    const dots = document.getElementById("dots");
    const prev = document.getElementById("prev");
    const next = document.getElementById("next");
    const counter = document.getElementById("counter");
    const walk = document.getElementById("walk");
    if (!tabs.length || !panel || !diagram) return;

    const state = { scenario: "grant", index: 0, focusNode: null };

    function stepsFor(nodeId) {
      const out = [];
      SCENARIOS[state.scenario].forEach((s, i) => { if (s.node === nodeId) out.push(i); });
      return out;
    }

    function inPath(nodeId) {
      return SCENARIOS[state.scenario].some((s) => s.node === nodeId || s.from === nodeId);
    }

    function drawDiagram() {
      const steps = SCENARIOS[state.scenario];
      const current = state.focusNode ? null : steps[state.index];
      diagram.dataset.scenario = state.scenario;
      for (const button of nodeButtons) {
        const id = button.dataset.node;
        const info = NODES[id];
        button.dataset.inPath = String(inPath(id));
        let role = "";
        if (state.focusNode === id) role = "active";
        else if (current && current.node === id) role = "active";
        else if (current && current.from === id) role = "from";
        if (role) button.dataset.role = role; else delete button.dataset.role;
        button.setAttribute("aria-pressed", role === "active" ? "true" : "false");

        let badges = button.querySelector(".node-steps");
        if (badges) badges.remove();
        const nums = stepsFor(id);
        const labelParts = [info.name];
        if (nums.length) {
          badges = el("span", "node-steps");
          badges.setAttribute("aria-hidden", "true");
          for (const n of nums.slice(0, 3)) badges.append(el("span", "", String(n + 1)));
          button.append(badges);
          labelParts.push("step " + nums.map((n) => n + 1).join(", "));
        } else if (!inPath(id)) {
          labelParts.push("not on this path");
        }
        button.setAttribute("aria-label", labelParts.join(", "));
      }
    }

    function drawDots() {
      dots.replaceChildren();
      SCENARIOS[state.scenario].forEach((s, i) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = String(i + 1);
        b.setAttribute("aria-label", "Step " + (i + 1) + ": " + s.title);
        if (!state.focusNode && i === state.index) b.setAttribute("aria-current", "step");
        b.addEventListener("click", () => go(i));
        dots.append(b);
      });
    }

    function drawStep() {
      const steps = SCENARIOS[state.scenario];
      const s = steps[state.index];
      const title = el("h2", "step-title", s.title);
      title.append(el("span", "status", s.status === "proposed" ? "Proposed, not in current code" : "Implemented"));
      title.lastChild.dataset.kind = s.status;
      const hop = el("p", "hop");
      if (s.from) {
        hop.append(el("strong", "", NODES[s.from].name), document.createTextNode(" → "), el("strong", "", NODES[s.node].name));
      } else {
        hop.append(document.createTextNode("Inside "), el("strong", "", NODES[s.node].name));
      }
      const chips = el("div", "chips");
      chips.append(
        chip("What crosses this boundary", s.crosses, "", undefined),
        chip("Raw API key visible here?", s.key, s.keyNote, keyTone(s.key)),
        chip("Prompt visible here?", s.prompt, s.promptNote, promptTone(s.prompt)),
        chip("Enforcing browser primitive", s.primitive, "", undefined),
      );
      panel.replaceChildren(title, hop, el("p", "body", s.body), chips);
      counter.textContent = LABELS[state.scenario] + " · step " + (state.index + 1) + " of " + steps.length;
      prev.disabled = state.index === 0;
      next.disabled = state.index === steps.length - 1;
    }

    function drawNode(id) {
      const info = NODES[id];
      const title = el("h2", "step-title", info.name);
      const hop = el("p", "hop", "Not on the " + LABELS[state.scenario] + " path. Component summary:");
      const chips = el("div", "chips");
      chips.append(
        chip("Role in the system", info.desc.split(". ")[0].replace(/\.$/, "") + ".", "", undefined),
        chip("Raw API key visible here?", info.key, "", keyTone(info.key)),
        chip("Prompt visible here?", info.prompt, "", promptTone(info.prompt)),
        chip("Enforcing browser primitive", info.primitive, "", undefined),
      );
      panel.replaceChildren(title, hop, el("p", "body", info.desc), chips);
      counter.textContent = LABELS[state.scenario] + " · component view";
      prev.disabled = false;
      next.disabled = false;
    }

    function render() {
      drawDiagram();
      drawDots();
      if (state.focusNode) drawNode(state.focusNode); else drawStep();
    }

    function go(i) {
      const n = SCENARIOS[state.scenario].length;
      state.focusNode = null;
      state.index = Math.max(0, Math.min(n - 1, i));
      render();
    }

    function selectScenario(id, focusTab) {
      state.scenario = id;
      state.index = 0;
      state.focusNode = null;
      for (const t of tabs) {
        const on = t.dataset.scenario === id;
        t.setAttribute("aria-selected", String(on));
        t.tabIndex = on ? 0 : -1;
        if (on) {
          walk.setAttribute("aria-labelledby", t.id);
          if (focusTab) t.focus();
        }
      }
      render();
    }

    tabs.forEach((t, i) => {
      t.addEventListener("click", () => selectScenario(t.dataset.scenario, false));
      t.addEventListener("keydown", (event) => {
        let j = null;
        if (event.key === "ArrowRight") j = (i + 1) % tabs.length;
        else if (event.key === "ArrowLeft") j = (i - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") j = 0;
        else if (event.key === "End") j = tabs.length - 1;
        if (j === null) return;
        event.preventDefault();
        selectScenario(tabs[j].dataset.scenario, true);
      });
    });

    prev.addEventListener("click", () => go(state.focusNode ? state.index : state.index - 1));
    next.addEventListener("click", () => go(state.focusNode ? state.index : state.index + 1));

    for (const button of nodeButtons) {
      button.addEventListener("click", () => {
        const id = button.dataset.node;
        const nums = stepsFor(id);
        if (nums.length) {
          // Cycle through this component's steps on repeated selection.
          const after = nums.find((n) => n > state.index && !state.focusNode);
          const target = SCENARIOS[state.scenario][state.index].node === id && !state.focusNode && after !== undefined ? after : nums[0];
          go(target);
        } else {
          state.focusNode = id;
          render();
        }
      });
    }

    render();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
