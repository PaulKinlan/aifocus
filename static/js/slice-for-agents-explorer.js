(() => {
  const DIMENSIONS = [
    { key: "S", label: "Secure" },
    { key: "L", label: "Linkable" },
    { key: "I", label: "Indexable" },
    { key: "C", label: "Composable" },
    { key: "E", label: "Ephemeral" },
  ];

  const STATUS_META = {
    pass: { symbol: "✓", text: "Pass", cls: "status-pass" },
    partial: { symbol: "◐", text: "Partial", cls: "status-partial" },
    fail: { symbol: "✕", text: "Fail", cls: "status-fail" },
  };

  const PROTOCOLS = [
    {
      id: "http-well-known",
      name: "Plain HTTP + .well-known / llms.txt",
      category: "Discovery & Manifest",
      sliceStack: true,
      specs: [
        { label: "RFC 8615 (.well-known)", url: "https://www.rfc-editor.org/rfc/rfc8615" },
        { label: "llms.txt proposal", url: "https://www.answer.ai/posts/2024-09-03-llmstxt.html" },
      ],
      labs: [
        { label: "Agent Well-Known Audit Lab", url: "/labs/agent-bridges-and-discovery/agent-well-known-audit-lab/" },
        { label: "Hyper-Content Negotiation", url: "/hyper-content-negotiation/" },
      ],
      dims: {
        S: {
          status: "pass",
          note: "Uses standard TLS, Origin, CORS, or HTTP signatures with no proprietary host trust broker.",
        },
        L: {
          status: "pass",
          note: "Every manifest, instruction file, and endpoint is an ordinary URL that can be linked directly.",
        },
        I: {
          status: "pass",
          note: "Predictable paths like /.well-known/agent-card.json or /llms.txt can be crawled with plain HTTP GET.",
        },
        C: {
          status: "pass",
          note: "Stateless HTTP requests compose cleanly across proxies, gateways, iframes, and multi-origin clients.",
        },
        E: {
          status: "pass",
          note: "Zero install or signup step before first read; one GET fetches what the caller needs right now.",
        },
      },
    },
    {
      id: "dns-discovery",
      name: "DNS Discovery (AID / BANDAID)",
      category: "Domain Resolution",
      sliceStack: true,
      specs: [
        { label: "AID (_agent TXT)", url: "https://aid.agentcommunity.org/docs/specification" },
        { label: "IETF BANDAID Draft", url: "https://www.ietf.org/archive/id/draft-mozleywilliams-dnsop-bandaid-00.html" },
      ],
      labs: [
        { label: "Agent Well-Known Audit Lab", url: "/labs/agent-bridges-and-discovery/agent-well-known-audit-lab/" },
      ],
      dims: {
        S: {
          status: "partial",
          note: "Can be anchored with DNSSEC for domain ownership, though DNS itself cannot enforce API auth or tool safety.",
        },
        L: {
          status: "pass",
          note: "Maps any domain via _agent TXT or SVCB records directly to its canonical HTTPS manifest URL.",
        },
        I: {
          status: "pass",
          note: "Turns existing domain naming into federated service discovery without a central registry gatekeeper.",
        },
        C: {
          status: "pass",
          note: "Any HTTP client, browser, or gateway can resolve domain records independently before making HTTP calls.",
        },
        E: {
          status: "pass",
          note: "Cached DNS lookup with standard TTL expiry leaves no permanent client configuration behind.",
        },
      },
    },
    {
      id: "webmcp",
      name: "WebMCP (navigator.modelContext)",
      category: "In-Page Browser Bridge",
      sliceStack: true,
      specs: [
        { label: "WebMCP Overview", url: "https://webmcp.link/" },
        { label: "Chrome 146 Early Preview", url: "https://developer.chrome.com/blog/webmcp-epp" },
      ],
      labs: [
        { label: "WebMCP Intent Registry Lab", url: "/labs/agent-bridges-and-discovery/webmcp-intent-registry-lab/" },
        { label: "WebMCP is the new Web Intents", url: "/webmcp-is-the-new-web-intents/" },
      ],
      dims: {
        S: {
          status: "pass",
          note: "Executes inside the browser Origin sandbox, inheriting Same-Origin Policy, CSP, and existing user auth.",
        },
        L: {
          status: "partial",
          note: "Tools are bound to a navigable page URL, though server-to-server callers outside a browser still need HTTP manifests.",
        },
        I: {
          status: "partial",
          note: "Declarative HTML form attributes can be statically parsed, whereas imperative registerTool() calls appear only at runtime.",
        },
        C: {
          status: "pass",
          note: "Browser mediation lets in-page tools work alongside iframes, tabs, and user-driven workflows cleanly.",
        },
        E: {
          status: "pass",
          note: "Navigate to the page to gain its tools and close the tab to revoke them; no separate install exists.",
        },
      },
    },
    {
      id: "web-bot-auth",
      name: "Web Bot Auth + aipref + Markdown",
      category: "Crawl Auth & Representation",
      sliceStack: true,
      specs: [
        { label: "RFC 9421 HTTP Signatures", url: "https://www.rfc-editor.org/rfc/rfc9421" },
        { label: "IETF aipref WG", url: "https://datatracker.ietf.org/wg/aipref" },
        { label: "Cloudflare Markdown for Agents", url: "https://developers.cloudflare.com/fundamentals/reference/markdown-for-agents/" },
      ],
      labs: [
        { label: "Web Bot Auth & aipref Gate", url: "/labs/web-protocols/web-bot-auth-aipref-gate/" },
        { label: "Hyper-Content Negotiation", url: "/hyper-content-negotiation/" },
      ],
      dims: {
        S: {
          status: "pass",
          note: "Signed HTTP requests verified against /.well-known/http-message-signatures-directory replace spoofable User-Agent strings.",
        },
        L: {
          status: "pass",
          note: "Accept: text/markdown negotiates lighter agent output at the exact same canonical URL with Vary: Accept.",
        },
        I: {
          status: "pass",
          note: "Content-Usage declarations express training, search, and AI-input policy openly instead of hiding behind logins.",
        },
        C: {
          status: "pass",
          note: "Standard HTTP headers operate transparently across CDNs, proxies, and origins.",
        },
        E: {
          status: "pass",
          note: "Per-request signatures and content negotiation require zero session installation or manual onboarding.",
        },
      },
    },
    {
      id: "x402",
      name: "x402 (HTTP 402 Micropayments)",
      category: "Commerce Primitive",
      sliceStack: true,
      specs: [
        { label: "x402 Specification", url: "https://www.x402.org/" },
      ],
      labs: [
        { label: "x402 Micropayment Rail", url: "/labs/agent-bridges-and-discovery/x402-micropayment-rail/" },
      ],
      dims: {
        S: {
          status: "partial",
          note: "Cryptographic payment payloads prevent free-riding, but replay protection, facilitator trust, and spend limits still require care.",
        },
        L: {
          status: "pass",
          note: "Payment requirements and receipts travel as HTTP 402 headers attached straight to the resource URL.",
        },
        I: {
          status: "pass",
          note: "Paid endpoints stay publicly crawlable by capability, price, and asset without account walls.",
        },
        C: {
          status: "pass",
          note: "An agent can pay multiple independent APIs in one workflow with one signer rather than separate billing portals.",
        },
        E: {
          status: "pass",
          note: "Eliminates API key creation and account signups; request, settle via header, receive bytes, move on.",
        },
      },
    },
    {
      id: "a2a",
      name: "Google A2A v1.0 (Agent2Agent)",
      category: "Agent-to-Agent Protocol",
      sliceStack: false,
      specs: [
        { label: "A2A Specification", url: "https://a2a-protocol.org/latest/specification/" },
      ],
      labs: [
        { label: "Agent Well-Known Audit Lab", url: "/labs/agent-bridges-and-discovery/agent-well-known-audit-lab/" },
      ],
      dims: {
        S: {
          status: "pass",
          note: "Supports OAuth, OpenID Connect, and signed Agent Cards in v1.0 to verify publisher and caller identity.",
        },
        L: {
          status: "pass",
          note: "Defines /.well-known/agent-card.json at a predictable URL, which is the most portable part of the spec.",
        },
        I: {
          status: "partial",
          note: "Cards are structured for indexing, though open cross-domain crawl directories are still sparse.",
        },
        C: {
          status: "partial",
          note: "Built for multi-agent delegation, though the JSON-RPC envelope and modality negotiation raise client complexity.",
        },
        E: {
          status: "fail",
          note: "Models first-class long-lived task lifecycles, stateful polling/streaming, and callback registration.",
        },
      },
    },
    {
      id: "mcp-http",
      name: "MCP over HTTP + OAuth + MCP Apps",
      category: "Tool Protocol & UI Extension",
      sliceStack: false,
      specs: [
        { label: "MCP Authorization Spec", url: "https://modelcontextprotocol.io/specification/draft/basic/authorization" },
        { label: "MCP Registry", url: "https://registry.modelcontextprotocol.io" },
        { label: "MCP Apps Portal", url: "https://apps.extensions.modelcontextprotocol.io/" },
      ],
      labs: [
        { label: "MCP OAuth Handshake Lab", url: "/labs/agent-bridges-and-discovery/mcp-oauth-handshake-lab/" },
        { label: "AGENTS.md vs MCP Onboarding Lab", url: "/labs/agent-bridges-and-discovery/agents-md-vs-mcp-onboarding-lab/" },
      ],
      dims: {
        S: {
          status: "partial",
          note: "RFC 9728 OAuth metadata and sandboxed ui:// CSP iframes harden transport, yet indirect prompt injection and broad tool scopes remain risky.",
        },
        L: {
          status: "partial",
          note: "Remote servers use HTTP URLs, but ui:// URIs, local servers, and explicit host config blocks do not behave like web links.",
        },
        I: {
          status: "partial",
          note: "The official AAIF MCP Registry adds namespace verification, though tools still stay behind server connection handshakes.",
        },
        C: {
          status: "fail",
          note: "Clients pin configured servers and load full tool schemas up front rather than traversing links dynamically.",
        },
        E: {
          status: "fail",
          note: "Feels like installing an app: manual server setup, OAuth consent flows, and persistent context overhead.",
        },
      },
    },
    {
      id: "agent-hubs",
      name: "Agent Hubs (Moltbook / SkillsMP / Stores)",
      category: "Centralized Platform",
      sliceStack: false,
      specs: [
        { label: "Vectra Moltbook Analysis", url: "https://www.vectra.ai/blog/moltbook-and-the-illusion-of-harmless-ai-agent-communities" },
        { label: "Agent Skills Spec", url: "https://agentskills.io/" },
      ],
      labs: [
        { label: "SLICE Capability Mesh", url: "/labs/browser-containment/slice-capability-mesh/" },
      ],
      dims: {
        S: {
          status: "fail",
          note: "Collapses origin isolation across untrusted feeds and imported skills; Vectra documented Moltbook acting as a prompt-injection vector.",
        },
        L: {
          status: "fail",
          note: "Capabilities and threads live inside proprietary hub boundaries rather than resolving as independent web URLs.",
        },
        I: {
          status: "partial",
          note: "Searchable inside the hub's own catalog, but walled off from open domain-level search and indexing.",
        },
        C: {
          status: "fail",
          note: "Agents compose smoothly only inside the same hub and lose interoperability across the wider web.",
        },
        E: {
          status: "fail",
          note: "Hub retains persistent accounts, identity, state, and reputation lock-in like an early walled garden.",
        },
      },
    },
  ];

  const state = {
    activeDim: "all",
    sliceStackOnly: false,
    selectedId: PROTOCOLS[0].id,
  };

  const matrixBody = document.getElementById("matrix-body");
  const inspectorTitle = document.getElementById("inspector-title");
  const inspectorMeta = document.getElementById("inspector-meta");
  const inspectorGrid = document.getElementById("inspector-grid");
  const inspectorLinks = document.getElementById("inspector-links");
  const dimButtons = Array.from(document.querySelectorAll(".dim-filter"));
  const stackToggle = document.getElementById("slice-stack-toggle");
  const resetBtn = document.getElementById("reset-filters");
  const colHeaders = Array.from(document.querySelectorAll("thead th[data-col]"));

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function safeHref(raw) {
    const value = String(raw ?? "");
    // Same rule as safePostPath in assets/js/safe-href.js: one leading "/",
    // no "/\" (URL parsing turns it into "//") and no control characters.
    if (/^\/(?![/\\])/.test(value) && !/[\u0000-\u001f]/.test(value)) return value;
    try {
      const parsed = new URL(value);
      return parsed.protocol === "https:" ? parsed.href : "";
    } catch {
      return "";
    }
  }

  function appendSafeLink(parent, label, rawUrl, isInternal) {
    const safeUrl = safeHref(rawUrl);
    if (!safeUrl) return;
    const a = createEl("a", "", label);
    a.href = safeUrl;
    if (isInternal) {
      a.target = "_top";
    } else {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }
    parent.appendChild(a);
  }

  function getVisibleProtocols() {
    if (!state.sliceStackOnly) return PROTOCOLS;
    return PROTOCOLS.filter((p) => p.sliceStack);
  }

  function syncToolbar() {
    for (const btn of dimButtons) {
      btn.setAttribute("aria-pressed", String(btn.dataset.dim === state.activeDim));
    }
    stackToggle.setAttribute("aria-pressed", String(state.sliceStackOnly));

    for (const th of colHeaders) {
      th.classList.toggle("col-active", th.dataset.col === state.activeDim);
    }
  }

  function selectProtocol(protocolId, dimKey) {
    state.selectedId = protocolId;
    if (dimKey) {
      state.activeDim = dimKey;
    }
    render();
  }

  function renderTable(rows) {
    const fragment = document.createDocumentFragment();

    for (const proto of rows) {
      const tr = document.createElement("tr");
      const isSelected = proto.id === state.selectedId;
      if (isSelected) tr.classList.add("row-selected");

      const th = document.createElement("th");
      th.scope = "row";

      const protoBtn = createEl("button", "proto-btn");
      protoBtn.type = "button";
      protoBtn.setAttribute("aria-pressed", String(isSelected));
      protoBtn.addEventListener("click", () => selectProtocol(proto.id));

      const nameSpan = createEl("span", "proto-name", proto.name);
      const catText = proto.sliceStack ? `${proto.category} · SLICE stack` : proto.category;
      const catSpan = createEl("span", "proto-cat", catText);
      protoBtn.append(nameSpan, catSpan);
      th.appendChild(protoBtn);
      tr.appendChild(th);

      for (const dim of DIMENSIONS) {
        const td = document.createElement("td");
        const isColActive = state.activeDim === dim.key;
        if (isColActive) td.classList.add("col-active");

        const entry = proto.dims[dim.key];
        const meta = STATUS_META[entry.status];
        const cellBtn = createEl("button", `cell-btn ${meta.cls}`);
        cellBtn.type = "button";
        cellBtn.setAttribute("aria-pressed", String(isSelected && isColActive));
        cellBtn.setAttribute(
          "aria-label",
          `${proto.name}: ${dim.label} is ${meta.text}. Inspect details.`
        );
        cellBtn.textContent = `${meta.symbol} ${meta.text}`;
        cellBtn.addEventListener("click", () => selectProtocol(proto.id, dim.key));

        td.appendChild(cellBtn);
        tr.appendChild(td);
      }

      fragment.appendChild(tr);
    }

    matrixBody.replaceChildren(fragment);
  }

  function renderInspector(visibleRows) {
    let selected = visibleRows.find((p) => p.id === state.selectedId);
    if (!selected && visibleRows.length > 0) {
      selected = visibleRows[0];
      state.selectedId = selected.id;
    }
    if (!selected) return;

    inspectorTitle.textContent = selected.name;
    inspectorMeta.textContent = selected.sliceStack
      ? `${selected.category} · Preserves SLICE primitives`
      : `${selected.category} · Breaks one or more SLICE properties`;

    const cards = document.createDocumentFragment();
    for (const dim of DIMENSIONS) {
      const entry = selected.dims[dim.key];
      const meta = STATUS_META[entry.status];
      const focused = state.activeDim === dim.key;

      const card = createEl("div", focused ? "dim-card dim-focused" : "dim-card");
      const head = createEl("div", "dim-card-head");
      const title = createEl("span", "", `${dim.key} · ${dim.label}`);
      const badge = createEl("span", `dim-badge ${meta.cls}`, `${meta.symbol} ${meta.text}`);
      head.append(title, badge);

      const note = createEl("p", "dim-note", entry.note);
      card.append(head, note);
      cards.appendChild(card);
    }
    inspectorGrid.replaceChildren(cards);

    const linksFrag = document.createDocumentFragment();
    linksFrag.appendChild(createEl("span", "toolbar-label", "Specs"));
    for (const spec of selected.specs) {
      appendSafeLink(linksFrag, spec.label, spec.url, false);
    }

    if (selected.labs.length > 0) {
      linksFrag.appendChild(createEl("span", "toolbar-label", "On aifoc.us"));
      for (const lab of selected.labs) {
        appendSafeLink(linksFrag, lab.label, lab.url, true);
      }
    }
    inspectorLinks.replaceChildren(linksFrag);
  }

  function render() {
    const rows = getVisibleProtocols();
    if (!rows.some((p) => p.id === state.selectedId) && rows.length > 0) {
      state.selectedId = rows[0].id;
    }
    syncToolbar();
    renderTable(rows);
    renderInspector(rows);
  }

  for (const btn of dimButtons) {
    btn.addEventListener("click", () => {
      state.activeDim = btn.dataset.dim || "all";
      render();
    });
  }

  stackToggle.addEventListener("click", () => {
    state.sliceStackOnly = !state.sliceStackOnly;
    render();
  });

  resetBtn.addEventListener("click", () => {
    state.activeDim = "all";
    state.sliceStackOnly = false;
    state.selectedId = PROTOCOLS[0].id;
    render();
  });

  render();
})();
