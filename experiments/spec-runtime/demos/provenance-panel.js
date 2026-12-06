function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null) continue;
    if (k === "className") node.className = v;
    else if (k === "checked") node.checked = Boolean(v);
    else if (k === "hidden") node.hidden = Boolean(v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    node.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

export async function mountModelSwitcher() {
  if (document.querySelector("[data-spec-model-bar]")) return;
  const nav = document.querySelector("header.nav");
  if (!nav) return;

  const bar = el("section", { className: "card model-bar", "data-spec-model-bar": "true" });
  const statusBadge = el("span", { className: "badge" }, "Loading runtime model config...");
  const providerSel = el("select", { title: "LLM Provider" });
  const modelSel = el("select", { title: "Model ID" });
  const customInput = el("input", {
    type: "text",
    placeholder: "Enter custom model ID...",
    hidden: true,
    "aria-label": "Custom model ID",
  });
  const googleApiSel = el("select", { title: "Google API endpoint", hidden: true },
    el("option", { value: "interactions" }, "Google Interactions API"),
    el("option", { value: "generateContent" }, "Google generateContent API"),
  );
  const cacheChk = el("input", { type: "checkbox", checked: true });
  const cacheLabel = el("label", { className: "muted" }, cacheChk, " Cache");
  const btnApply = el("button", { type: "button" }, "Apply");
  const btnReload = el("button", { type: "button", className: "primary" }, "Apply & Reload");
  const btnShowCode = el("button", { type: "button", hidden: true, "data-spec-show-code": "true" }, "Show Experiment Code");

  const headerRow = el("div", { className: "row" },
    el("strong", {}, "Synthesis Model"),
    statusBadge,
    el("span", { style: "flex:1 1 auto" }),
    btnShowCode,
  );
  const controlsRow = el("div", { className: "row" },
    providerSel,
    modelSel,
    customInput,
    googleApiSel,
    cacheLabel,
    btnApply,
    btnReload,
  );
  bar.replaceChildren(headerRow, controlsRow);
  nav.insertAdjacentElement("afterend", bar);

  const toggleSourceDrawerVisibility = () => {
    const drawer = document.getElementById("experiment-source-drawer");
    if (drawer) btnShowCode.hidden = false;
  };
  setTimeout(toggleSourceDrawerVisibility, 0);

  btnShowCode.addEventListener("click", () => {
    const drawer = document.getElementById("experiment-source-drawer");
    if (!drawer) return;
    drawer.open = true;
    drawer.dispatchEvent(new Event("toggle"));
    drawer.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  let configData = null;

  function populateModels(provider, selectedModel) {
    const entry = configData?.catalog?.[provider];
    const models = entry?.models || [];
    modelSel.replaceChildren(
      ...models.map((m) =>
        el("option", { value: m.id }, `${m.id}${m.alias ? ` (${m.alias})` : ""}`),
      ),
      el("option", { value: "__custom__" }, "Custom model ID..."),
    );
    const known = models.some((m) => m.id === selectedModel);
    if (known) {
      modelSel.value = selectedModel;
      customInput.hidden = true;
    } else if (selectedModel) {
      modelSel.value = "__custom__";
      customInput.value = selectedModel;
      customInput.hidden = false;
    } else if (entry?.defaultModel) {
      modelSel.value = entry.defaultModel;
      customInput.hidden = true;
    }
    googleApiSel.hidden = provider !== "google";
  }

  function updateStatusBadge(resolved, useCache) {
    const apiSuffix = resolved.googleApi ? ` (${resolved.googleApi})` : "";
    statusBadge.textContent = `Active: ${resolved.provider}/${resolved.model}${apiSuffix}${useCache ? "" : " [no-cache]"}`;
    statusBadge.className = resolved.provider === "mock" ? "badge warn" : "badge ok";
  }

  try {
    const res = await fetch("/api/config");
    configData = await res.json();
    const { catalog = {}, envProviders = {}, resolved = {}, current = {} } = configData;

    providerSel.replaceChildren(
      ...Object.entries(catalog).map(([key, cfg]) => {
        const keyNote = cfg.envKeys?.length
          ? (envProviders[key] ? " (key set)" : " (no key)")
          : "";
        return el("option", { value: key }, `${key}${keyNote}`);
      }),
    );

    providerSel.value = resolved.provider || "mock";
    populateModels(providerSel.value, resolved.model);
    googleApiSel.value = resolved.googleApi || "interactions";
    cacheChk.checked = current.useCache !== false;
    updateStatusBadge(resolved, cacheChk.checked);
  } catch {
    statusBadge.textContent = "Server offline (using page static HTML)";
    statusBadge.className = "badge";
    controlsRow.hidden = true;
    return;
  }

  providerSel.addEventListener("change", () => {
    const p = providerSel.value;
    const def = configData?.catalog?.[p]?.defaultModel || "";
    populateModels(p, def);
  });

  modelSel.addEventListener("change", () => {
    customInput.hidden = modelSel.value !== "__custom__";
    if (!customInput.hidden) customInput.focus();
  });

  async function applyConfig({ reload = false } = {}) {
    const provider = providerSel.value;
    const model = modelSel.value === "__custom__" ? customInput.value.trim() : modelSel.value;
    const payload = {
      provider,
      model: model || undefined,
      googleApi: provider === "google" ? googleApiSel.value : undefined,
      useCache: cacheChk.checked,
    };
    const r = await fetch("/api/config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const out = await r.json();
    if (!r.ok || !out.ok) {
      statusBadge.textContent = out.error || "Config update failed";
      statusBadge.className = "badge err";
      return;
    }
    if (window.api && typeof window.api.__reset === "function") {
      window.api.__reset();
    }
    updateStatusBadge(out.resolved, payload.useCache);
    if (reload) {
      location.reload();
    }
  }

  btnApply.addEventListener("click", () => applyConfig({ reload: false }));
  btnReload.addEventListener("click", () => applyConfig({ reload: true }));
}

export function mountSourceInspector(containerSelector = "#experiment-source-drawer") {
  if (document.getElementById("experiment-source-drawer")) return;
  const main = document.querySelector("main") || document.body;
  const provenanceHost = document.querySelector("#provenance-panel");

  const drawer = el("details", { className: "card source-drawer", id: containerSelector.replace(/^#/, "") });
  const summary = el("summary", {}, "Show Experiment Code (Spec, Author JS, Synthesized Output, Host Contract)");
  const tabRow = el("div", { className: "tab-row" });
  const copyBtn = el("button", { type: "button", className: "tab-btn" }, "Copy Active Tab");
  const codePre = el("pre", { className: "code-block" }, "Open drawer to load experiment source...");
  drawer.replaceChildren(summary, tabRow, codePre);

  if (provenanceHost && provenanceHost.parentNode === main) {
    main.insertBefore(drawer, provenanceHost);
  } else {
    main.append(drawer);
  }

  const barBtn = document.querySelector("[data-spec-show-code]");
  if (barBtn) barBtn.hidden = false;

  let activeTab = "spec";
  let sourcePayload = null;
  let loadingSource = false;

  const TABS = [
    { id: "spec", label: "Spec / Declaration" },
    { id: "author", label: "Page Author Script" },
    { id: "synthesized", label: "Synthesized JS (Live)" },
    { id: "transport", label: "Host Transport Contract" },
    { id: "html", label: "Full Demo HTML" },
  ];

  function collectSynthesizedText() {
    const sections = [];
    const prov = Array.isArray(navigator.__specProvenance) ? navigator.__specProvenance : [];
    const scripts = [...document.querySelectorAll("script[data-spec-mount]")];
    for (const s of scripts) {
      sections.push(`// Injected shim for ${s.dataset.specMount} (hash: ${s.dataset.specHash || "n/a"})\n${s.textContent.trim()}`);
    }
    if (window.api && typeof window.api.__inspect === "function") {
      const dyn = window.api.__inspect().materialized || [];
      for (const item of dyn) {
        sections.push(`// Dynamic window.api.${item.path} -> [${item.plan?.matchedTransports?.join(", ") || "pure-js"}]\n${item.code || ""}`);
      }
    }
    if (!sections.length && prov.some((p) => p.materialized === false)) {
      return "// Lazy Proxy shell active on window/navigator. Trigger the capability (e.g. click observe/run) to synthesize and view the generated implementation here.";
    }
    return sections.length
      ? sections.join("\n\n// ----------------------------------------\n\n")
      : "// No synthesized capability code active on this page yet. Open via the Interceptium CLI or invoke a Proxy capability first.";
  }

  function renderActiveTab() {
    if (!sourcePayload) return;
    tabRow.replaceChildren(
      ...TABS.map((t) => {
        const b = el("button", {
          type: "button",
          className: `tab-btn${activeTab === t.id ? " active" : ""}`,
        }, t.label);
        b.addEventListener("click", () => {
          activeTab = t.id;
          renderActiveTab();
        });
        return b;
      }),
      el("span", { style: "flex:1 1 auto" }),
      copyBtn,
    );

    let text = "";
    if (activeTab === "spec") {
      if (sourcePayload.specDeclarations?.length) {
        text = sourcePayload.specDeclarations
          .map((d) => {
            const parts = [`<!-- ${d.kind} mount=${d.mount} transport=${d.transport} format=${d.format} -->`];
            if (d.tagSnippet) parts.push(d.tagSnippet);
            if (d.href && d.content) parts.push(`\n/* Linked spec file: ${d.href} */\n${d.content}`);
            return parts.join("\n");
          })
          .join("\n\n");
      } else {
        text = "// Zero-spec page: no <script type=\"text/spec\"> or <link rel=\"spec\"> declarations exist in HTML.\n// Calls to window.api.* are intercepted at runtime by a recursive Proxy and matched against allowlisted host transports.";
      }
    } else if (activeTab === "author") {
      text = sourcePayload.authorScripts?.length
        ? sourcePayload.authorScripts.map((s) => `// <script type="${s.type}">\n${s.content}`).join("\n\n")
        : "// No inline author script found on this page.";
    } else if (activeTab === "synthesized") {
      text = collectSynthesizedText();
    } else if (activeTab === "transport") {
      text = (sourcePayload.transportSchemas || [])
        .map((t) => `[${t.name} v${t.schemaVersion}] ${t.description}\n${t.schemaText}`)
        .join("\n\n");
    } else {
      text = sourcePayload.rawHtml || "";
    }
    codePre.textContent = text;
  }

  async function loadSource() {
    if (loadingSource) return;
    loadingSource = true;
    const pagePath = location.pathname === "/" ? "/index.html" : location.pathname;
    try {
      const r = await fetch(`/api/demo-source?page=${encodeURIComponent(pagePath)}`);
      if (!r.ok) {
        codePre.textContent = `Could not load demo source (HTTP ${r.status}).`;
        return;
      }
      sourcePayload = await r.json();
      renderActiveTab();
    } catch {
      codePre.textContent = "Start the local demo server to inspect raw HTML, spec files, and host transport schemas.";
    } finally {
      loadingSource = false;
    }
  }

  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(codePre.textContent || "");
      copyBtn.textContent = "Copied";
      setTimeout(() => { copyBtn.textContent = "Copy Active Tab"; }, 1200);
    } catch {}
  });

  drawer.addEventListener("toggle", () => {
    if (drawer.open && !sourcePayload) loadSource();
  });
  window.addEventListener("spec-materialized", () => {
    if (sourcePayload) renderActiveTab();
  });
  window.addEventListener("api-discovered", () => {
    if (sourcePayload) renderActiveTab();
  });
}

export function mountProvenancePanel(containerSelector = "#provenance-panel") {
  mountModelSwitcher();
  mountSourceInspector();

  const host = document.querySelector(containerSelector);
  if (!host) return;

  function render() {
    const entries = Array.isArray(navigator.__specProvenance) ? navigator.__specProvenance : [];
    if (!entries.length) {
      host.replaceChildren(
        el("div", { className: "card" },
          el("strong", {}, "Synthesized Runtime Inactive"),
          el("p", { className: "muted" }, "This page either opened outside the Interceptium CDP proxy, or uses lazy/dynamic Proxy shells that synthesize only on first invocation."),
        ),
      );
      return;
    }

    const cards = entries.map((p) => {
      const pending = p.materialized === false;
      const statusBadge = pending
        ? el("span", { className: "badge warn" }, "Lazy Proxy (pending first call)")
        : el("span", { className: p.verification?.ok ? "badge ok" : "badge err" }, p.verification?.ok ? "Verified in node:vm" : "Verification Failed");

      const assertionList = (p.verification?.assertions || []).length
        ? el("ul", {},
            ...(p.verification?.assertions || []).map((a) =>
              el("li", {}, `${a.ok ? "[PASS]" : "[FAIL]"} ${a.name}`),
            ),
          )
        : null;

      const modelLabel = p.googleApi ? `${p.provider} / ${p.model} (${p.googleApi})` : `${p.provider} / ${p.model}`;

      return el("div", { className: "card" },
        el("div", { className: "row" },
          statusBadge,
          el("span", { className: "badge" }, p.cached ? "Cache Hit" : pending ? "Zero-fetch Shell" : "Fresh Synthesis"),
          el("span", { className: "badge" }, modelLabel),
        ),
        el("p", {}, el("strong", {}, "Mount: "), el("code", {}, p.mount), " via ", el("code", {}, p.transport || "auto")),
        el("p", { className: "muted" },
          `Format: ${p.format} | Source: ${p.sourceKind} | Synthesis: ${p.synthesisMs || 0}ms | Total resolve: ${p.resolveMs || 0}ms`,
        ),
        p.href ? el("p", { className: "muted" }, `Spec URL: ${p.href}`) : null,
        el("p", { className: "muted" }, `Spec hash: ${p.specHash?.slice(0, 16)}... | Artifact key: ${p.artifactKey?.slice(0, 16)}...`),
        p.integrity ? el("p", { className: "muted" }, `SRI: ${p.integrity}`) : null,
        assertionList,
      );
    });

    host.replaceChildren(el("h2", {}, "Runtime Synthesis Provenance"), ...cards);
  }

  render();
  window.addEventListener("spec-materialized", render);
  window.addEventListener("api-discovered", render);
}
