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

const STAGE_TO_STEP = {
  parse: 0,
  "cache-check": 1,
  "cache-hit": 1,
  plan: 1,
  "llm-connect": 2,
  reasoning: 2,
  streaming: 2,
  verify: 3,
  install: 4,
  complete: 4,
  refused: 4,
  error: 3,
};

const STEP_LABELS = [
  "1. Parse / Intercept",
  "2. Cache / Plan",
  "3. Stream LLM",
  "4. Verify (node:vm)",
  "5. Install / Bind",
];

function fmtElapsed(ms) {
  return `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)}s`;
}

export function mountActivityHud({ expandedByDefault = false, container = null, onConnected = null } = {}) {
  if (document.querySelector("[data-spec-activity-hud]")) return null;

  const anchorAfter = document.querySelector("[data-spec-model-bar]") || document.querySelector("header.nav");
  const targetHost = container ? document.querySelector(container) : null;
  if (!targetHost && !anchorAfter) return null;

  let expanded = Boolean(expandedByDefault);
  const hud = el("section", { className: "activity-hud", "data-spec-activity-hud": "true" });

  const statusBadge = el("span", { className: "badge" }, "Live Stream: connecting...");
  const jobTitle = el("span", { className: "muted" }, "Idle");
  const timerBadge = el("span", { className: "badge", hidden: true }, "0.0s");
  const statsBadge = el("span", { className: "badge", hidden: true }, "");
  const toggleBtn = el("button", { type: "button" }, expanded ? "Hide Stream" : "Show Stream");

  const headRow = el("div", { className: "activity-hud-head" },
    el("strong", {}, "Runtime Activity"),
    statusBadge,
    jobTitle,
    timerBadge,
    statsBadge,
    el("span", { style: "flex:1 1 auto" }),
    toggleBtn,
  );

  const consentBanner = el("div", { className: "consent-banner", hidden: true });
  const bodyWrap = el("div", { hidden: !expanded });
  const stepsRow = el("div", { className: "pipeline-steps" });
  const stepMessage = el("p", { className: "muted" }, "Waiting for Interceptium synthesis, Proxy traps, or window.api.* calls...");
  const planBanner = el("p", { className: "muted", hidden: true });
  const reasoningStrip = el("div", { className: "reasoning-strip", hidden: true });
  const streamMeta = el("div", { className: "row", hidden: true });
  const streamPane = el("pre", { className: "stream-pane", hidden: true });
  const verifyList = el("ul", { hidden: true });
  const recentFeed = el("div", { className: "activity-feed", hidden: true });

  bodyWrap.replaceChildren(
    stepsRow,
    stepMessage,
    planBanner,
    reasoningStrip,
    streamMeta,
    streamPane,
    verifyList,
    recentFeed,
  );
  hud.replaceChildren(headRow, consentBanner, bodyWrap);

  if (targetHost) {
    targetHost.replaceChildren(hud);
  } else {
    anchorAfter.insertAdjacentElement("afterend", hud);
  }

  toggleBtn.addEventListener("click", () => {
    expanded = !expanded;
    bodyWrap.hidden = !expanded;
    toggleBtn.textContent = expanded ? "Hide Stream" : "Show Stream";
  });

  function expandHud() {
    if (!expanded) {
      expanded = true;
      bodyWrap.hidden = false;
      toggleBtn.textContent = "Hide Stream";
    }
  }

  const jobsById = new Map();
  let jobOrder = [];
  let selectedJobId = null;
  let pendingConsents = [];
  let timerHandle = null;

  function upsertJob(job) {
    if (!job?.jobId) return null;
    const prev = jobsById.get(job.jobId) || {};
    const merged = { ...prev, ...job };
    jobsById.set(job.jobId, merged);
    jobOrder = [job.jobId, ...jobOrder.filter((id) => id !== job.jobId)].slice(0, 12);
    return merged;
  }

  function currentJob() {
    for (const id of jobOrder) {
      const j = jobsById.get(id);
      if (j?.status === "running") return j;
    }
    if (selectedJobId && jobsById.has(selectedJobId)) return jobsById.get(selectedJobId);
    return jobOrder.length ? jobsById.get(jobOrder[0]) : null;
  }

  function syncTimer() {
    const running = jobOrder.some((id) => jobsById.get(id)?.status === "running");
    if (running && !timerHandle) {
      timerHandle = setInterval(() => {
        const j = currentJob();
        if (j?.status === "running" && j.startedAt) {
          timerBadge.textContent = fmtElapsed(Date.now() - j.startedAt);
        }
      }, 100);
    } else if (!running && timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
  }

  function render() {
    const job = currentJob();
    const running = job?.status === "running";
    hud.classList.toggle("is-active", Boolean(running));

    if (pendingConsents.length) {
      expandHud();
      const first = pendingConsents[0];
      consentBanner.hidden = false;
      consentBanner.textContent = `Host consent required in CLI terminal: Allow ${first.origin} to use '${first.transport}'? Answer [y/N] in the terminal (or run with --auto-consent).`;
    } else {
      consentBanner.hidden = true;
    }

    if (!job) {
      statusBadge.textContent = "Live Stream: connected";
      statusBadge.className = "badge ok";
      jobTitle.textContent = "Idle — trigger a demo or window.api.* call";
      timerBadge.hidden = true;
      statsBadge.hidden = true;
      return;
    }

    if (running) {
      statusBadge.textContent = `Stage: ${job.stage}`;
      statusBadge.className = "badge warn";
      timerBadge.textContent = fmtElapsed(Date.now() - (job.startedAt || Date.now()));
    } else if (job.status === "error") {
      statusBadge.textContent = "Failed";
      statusBadge.className = "badge err";
      timerBadge.textContent = fmtElapsed(job.durationMs);
    } else if (job.status === "refused") {
      statusBadge.textContent = "Refused (Safe Boundary)";
      statusBadge.className = "badge warn";
      timerBadge.textContent = fmtElapsed(job.durationMs);
    } else {
      statusBadge.textContent = job.cached ? "Cached Ready" : "Ready";
      statusBadge.className = "badge ok";
      timerBadge.textContent = fmtElapsed(job.durationMs);
    }

    const apiNote = job.googleApi ? ` (${job.googleApi})` : "";
    jobTitle.textContent = `${job.mount || job.kind} <- ${job.provider}/${job.model}${apiNote}`;
    timerBadge.hidden = false;

    const lineCount = job.code ? job.code.split(/\r?\n/).length : 0;
    if (job.codeChars > 0 || job.reasoningChars > 0) {
      const parts = [];
      if (job.reasoningChars > 0) parts.push(`reason ${job.reasoningChars}ch`);
      if (job.codeChars > 0) parts.push(`code ${job.codeChars}ch / ${lineCount}L`);
      if (job.attempt > 1) parts.push(`attempt ${job.attempt}/${job.maxAttempts || 3}`);
      statsBadge.textContent = parts.join(" · ");
      statsBadge.hidden = false;
    } else {
      statsBadge.hidden = true;
    }

    const activeIdx = STAGE_TO_STEP[job.stage] ?? 0;
    stepsRow.replaceChildren(
      ...STEP_LABELS.map((label, idx) => {
        let cls = "step-pill";
        if (job.status === "error" && idx === activeIdx) cls += " is-error";
        else if (running && idx === activeIdx) cls += " is-active";
        else if (!running || idx < activeIdx || idx === activeIdx) cls += " is-done";
        return el("span", { className: cls }, label);
      }),
    );

    stepMessage.textContent = job.message || "";

    if (job.plan) {
      const transports = job.plan.matchedTransports?.length ? job.plan.matchedTransports.join(" + ") : job.plan.status;
      planBanner.hidden = false;
      planBanner.textContent = `Binding Plan: [${transports}] — ${job.plan.rationale || ""}`;
    } else {
      planBanner.hidden = true;
    }

    if (job.reasoningChars > 0) {
      reasoningStrip.hidden = false;
      reasoningStrip.textContent = `Model Reasoning (${job.reasoningChars} chars):\n${job.reasoningTail || "..."}`;
      reasoningStrip.scrollTop = reasoningStrip.scrollHeight;
    } else {
      reasoningStrip.hidden = true;
    }

    if (job.code) {
      streamMeta.hidden = false;
      streamMeta.replaceChildren(
        el("strong", {}, running ? "Streaming Generated JavaScript:" : "Generated JavaScript:"),
        el("span", { className: "muted" }, `${lineCount} lines, ${job.codeChars} chars`),
      );
      streamPane.hidden = false;
      streamPane.textContent = job.code;
      if (running) streamPane.scrollTop = streamPane.scrollHeight;
    } else {
      streamMeta.hidden = true;
      streamPane.hidden = true;
    }

    if (job.verification?.assertions?.length) {
      verifyList.hidden = false;
      verifyList.replaceChildren(
        ...job.verification.assertions.map((a) =>
          el("li", {}, `${a.ok ? "[PASS]" : "[FAIL]"} ${a.name}${a.error ? `: ${a.error}` : ""}`),
        ),
      );
    } else {
      verifyList.hidden = true;
    }

    if (jobOrder.length > 1) {
      recentFeed.hidden = false;
      recentFeed.replaceChildren(
        el("span", { className: "muted" }, "Recent:"),
        ...jobOrder.slice(0, 6).map((id) => {
          const item = jobsById.get(id);
          const btn = el("button", {
            type: "button",
            className: `activity-chip${job.jobId === id ? " active" : ""}`,
          }, `${item?.mount || item?.kind || id} (${item?.cached ? "cached" : item?.status})`);
          btn.addEventListener("click", () => {
            selectedJobId = id;
            render();
          });
          return btn;
        }),
      );
    } else {
      recentFeed.hidden = true;
    }

    syncTimer();
  }

  let es = null;
  try {
    es = new EventSource("/api/events");
    let openedOnce = false;
    es.addEventListener("open", () => {
      if (!openedOnce) {
        openedOnce = true;
        onConnected?.();
      }
    });
    es.addEventListener("snapshot", (ev) => {
      try {
        const snap = JSON.parse(ev.data);
        pendingConsents = Array.isArray(snap.pendingConsents) ? snap.pendingConsents : [];
        const ordered = [...(snap.recentJobs || [])].reverse();
        for (const j of ordered) upsertJob(j);
        for (const j of snap.activeJobs || []) upsertJob(j);
        render();
      } catch {}
    });
    es.addEventListener("activity", (ev) => {
      try {
        const evt = JSON.parse(ev.data);
        if (evt.type === "job:start" && evt.job) {
          upsertJob(evt.job);
          selectedJobId = evt.job.jobId;
          if (evt.job.kind !== "lazy-proxy-shell") expandHud();
        } else if (evt.type === "job:stage") {
          const j = jobsById.get(evt.jobId);
          if (j) {
            j.stage = evt.stage;
            j.message = evt.message;
            if (evt.stage === "llm-connect" || evt.stage === "streaming") expandHud();
          }
        } else if (evt.type === "job:attempt") {
          const j = jobsById.get(evt.jobId);
          if (j) {
            j.attempt = evt.attempt;
            j.maxAttempts = evt.maxAttempts;
            j.code = "";
            j.codeChars = 0;
          }
        } else if (evt.type === "job:plan") {
          const j = jobsById.get(evt.jobId);
          if (j) j.plan = evt.plan;
        } else if (evt.type === "job:reasoning-delta") {
          const j = jobsById.get(evt.jobId);
          if (j) {
            j.reasoningChars = evt.totalChars;
            j.reasoningTail = evt.tail || `${j.reasoningTail || ""}${evt.delta}`.slice(-1500);
          }
        } else if (evt.type === "job:code-delta") {
          const j = jobsById.get(evt.jobId);
          if (j) {
            j.codeChars = evt.totalChars;
            j.code = `${j.code || ""}${evt.delta}`.slice(0, 65536);
            expandHud();
          }
        } else if (evt.type === "job:verify") {
          const j = jobsById.get(evt.jobId);
          if (j) j.verification = evt.verification;
        } else if (evt.type === "job:complete") {
          const j = jobsById.get(evt.jobId);
          if (j) {
            j.status = evt.status;
            j.stage = evt.status;
            j.cached = Boolean(evt.cached);
            j.durationMs = evt.durationMs;
            if (evt.code) j.code = evt.code;
            if (evt.verification) j.verification = evt.verification;
            if (evt.error) j.message = evt.error;
          }
        } else if (evt.type === "transport:event") {
          pendingConsents = Array.isArray(evt.pendingConsents) ? evt.pendingConsents : pendingConsents;
        }
        render();
      } catch {}
    });
    es.addEventListener("error", () => {
      if (!openedOnce) {
        onConnected?.();
      }
    });
    window.addEventListener("pagehide", () => {
      es?.close();
      if (timerHandle) clearInterval(timerHandle);
    }, { once: true });
  } catch {
    onConnected?.();
  }

  return { hud };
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

  mountActivityHud();

  setTimeout(() => {
    const drawer = document.getElementById("experiment-source-drawer");
    if (drawer) btnShowCode.hidden = false;
  }, 0);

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
