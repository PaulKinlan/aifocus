// Server-side Workbench shell renderer to eliminate multi-page navigation layout jumps and 1-2 frame flashes.

export const EAGER_SYNTH_PAGES = new Set([
  "/heart-rate.html",
  "/heart-rate-prose.html",
  "/haptics.html",
  "/thermal.html",
  "/ambient-light.html",
  "/app-workout.html",
  "/app-reader.html",
]);

export const SSR_NAV_GROUPS = [
  {
    heading: "Start Here",
    collapsible: false,
    items: [
      { id: "overview", label: "Overview", href: "/", group: "Start Here" },
      { id: "about", label: "How It Works", href: "/about.html", badge: "Start", group: "Start Here" },
      { id: "build", label: "Build", href: "/build.html", badge: "All Modes", group: "Start Here" },
      { id: "docs", label: "Docs & Help", href: "/docs.html", badge: "Docs", group: "Start Here" },
    ],
  },
  {
    heading: "Build New APIs",
    collapsible: true,
    items: [
      { id: "idl-studio", label: "WebIDL Studio", href: "/idl-studio.html", badge: "Studio", group: "Build New APIs" },
      { id: "hf-api-studio", label: "HF Model -> API", href: "/hf-api-studio.html", badge: "HF AI", group: "Build New APIs" },
      { id: "window-api", label: "Live App IDE", href: "/window-api.html", badge: "IDE", group: "Build New APIs" },
      { id: "spec-labs", label: "Spec Labs", href: "/spec-labs.html", badge: "Labs", group: "Build New APIs" },
      { id: "primitive-lab", label: "Primitives & Canvas Lab", href: "/primitive-lab.html", badge: "CSS + JS", group: "Build New APIs" },
      { id: "compare", label: "Compare Formats", href: "/compare-formats.html", group: "Build New APIs" },
    ],
  },
  {
    heading: "Reference Capabilities",
    collapsible: true,
    items: [
      {
        id: "os-capabilities",
        label: "OS Capabilities",
        href: "/os-capabilities.html",
        badge: "14 OS",
        group: "Reference Capabilities",
      },
      {
        id: "transports",
        label: "All Transports",
        href: "/transports.html",
        badge: "18+",
        group: "Reference Capabilities",
      },
      {
        id: "heart-rate",
        label: "Heart Rate (BLE)",
        href: "/heart-rate.html",
        group: "Reference Capabilities",
        variants: [
          { label: "WebIDL", href: "/heart-rate.html" },
          { label: "Prose", href: "/heart-rate-prose.html" },
          { label: "Zero-Spec Proxy", href: "/heart-rate-proxy.html" },
        ],
      },
      {
        id: "haptics",
        label: "Haptics (Taptic)",
        href: "/haptics.html",
        group: "Reference Capabilities",
        variants: [
          { label: "WebIDL", href: "/haptics.html" },
          { label: "Zero-Spec Proxy", href: "/haptics-proxy.html" },
        ],
      },
      {
        id: "thermal",
        label: "Thermal & Battery",
        href: "/thermal.html",
        group: "Reference Capabilities",
        variants: [
          { label: "WebIDL", href: "/thermal.html" },
          { label: "Zero-Spec Proxy", href: "/thermal-proxy.html" },
        ],
      },
      {
        id: "ambient-light",
        label: "Ambient Light",
        href: "/ambient-light.html",
        group: "Reference Capabilities",
        variants: [
          { label: "SRI Spec", href: "/ambient-light.html" },
          { label: "Zero-Spec Proxy", href: "/ambient-light-proxy.html" },
        ],
      },
      {
        id: "compute-pressure",
        label: "Compute Pressure",
        href: "/compute-pressure.html",
        badge: "Lazy Proxy",
        group: "Reference Capabilities",
      },
    ],
  },
  {
    heading: "Real-World Apps",
    collapsible: true,
    items: [
      { id: "app-workout", label: "Workout Coach", href: "/app-workout.html", badge: "BLE+Haptics", group: "Real-World Apps" },
      { id: "app-reader", label: "Focus Reader", href: "/app-reader.html", badge: "Light+DND", group: "Real-World Apps" },
      { id: "app-ai-studio", label: "Local AI Studio", href: "/app-ai-studio.html", badge: "Metal+Vision", group: "Real-World Apps" },
      { id: "app-desk-control", label: "Desk Hub", href: "/app-desk-control.html", badge: "Shell+Bio", group: "Real-World Apps" },
    ],
  },
];

export const SSR_PAGE_FLOW_META = {
  "/": { declaration: "Workbench Front Door", loadTiming: "Instant static", transports: "18 built-in + runtime" },
  "/about.html": { declaration: "Architecture Guide", loadTiming: "Instant static", transports: "Two-half security model" },
  "/build.html": { declaration: "All-Modes Capability Builder", loadTiming: "WebIDL + Prose + SRI + Lazy + Proxy", transports: "Pure JS / Built-in / host-*" },
  "/docs.html": { declaration: "Documentation Reference", loadTiming: "Instant static", transports: "Full system guide" },
  "/transports.html": { declaration: "Host Transport Directory", loadTiming: "Reads /api/transports + /api/permissions", transports: "18 built-in + host-*" },
  "/idl-studio.html": { declaration: "Interactive WebIDL", loadTiming: "On-demand 2-half synth", transports: "pure-js / 18 built-in / host-*" },
  "/hf-api-studio.html": { declaration: "HF Model -> WebIDL", loadTiming: "Simulated or Transformers.js", transports: "pure-js (WebGPU / WASM)" },
  "/spec-labs.html": { declaration: "Spec Verification Labs", loadTiming: "Server & VM APIs", transports: "Middleware + VM + DevRel" },
  "/primitive-lab.html": { declaration: "CSS / Canvas / Pure-JS", loadTiming: "Instant static + Blob import", transports: "None (pure browser)" },
  "/compare-formats.html": { declaration: "Artifact Provenance", loadTiming: "Reads /api/provenance", transports: "All cached artifacts" },
  "/loading.html": { declaration: "CDP Document Intercept", loadTiming: "Streaming pre-load", transports: "Pending target" },
  "/heart-rate.html": { declaration: "Inline WebIDL", loadTiming: "Eager (CDP Document)", transports: "ble-gatt" },
  "/heart-rate-prose.html": { declaration: "Inline Prose", loadTiming: "Eager (CDP Document)", transports: "ble-gatt" },
  "/heart-rate-proxy.html": { declaration: "Zero-Spec Proxy", loadTiming: "Lazy on first call", transports: "ble-gatt (planned)" },
  "/haptics.html": { declaration: "Inline WebIDL", loadTiming: "Eager (CDP Document)", transports: "macos-haptics" },
  "/haptics-proxy.html": { declaration: "Zero-Spec Proxy", loadTiming: "Lazy on first call", transports: "macos-haptics (planned)" },
  "/thermal.html": { declaration: "Inline WebIDL", loadTiming: "Eager (CDP Document)", transports: "macos-thermal" },
  "/thermal-proxy.html": { declaration: "Zero-Spec Proxy", loadTiming: "Lazy on first call", transports: "macos-thermal (planned)" },
  "/ambient-light.html": { declaration: "External SRI Link", loadTiming: "Eager (SHA-384)", transports: "macos-ambient-light" },
  "/ambient-light-proxy.html": { declaration: "Zero-Spec Proxy", loadTiming: "Lazy on first call", transports: "macos-ambient-light (planned)" },
  "/compute-pressure.html": { declaration: "External <link rel=spec>", loadTiming: "Lazy Proxy trap", transports: "macos-thermal" },
  "/window-api.html": { declaration: "Split-Pane Live App IDE", loadTiming: "Dynamic Proxy + AI Demo Builder", transports: "All registered + host-*" },
  "/os-capabilities.html": { declaration: "Direct RPC + Proxy + Builder", loadTiming: "Instant / Runtime Host Synth", transports: "14 OS (#5-#18) + host-*" },
  "/app-workout.html": { declaration: "Multi-Spec App", loadTiming: "Eager + Lazy Proxy", transports: "ble-gatt + haptics + thermal + audio" },
  "/app-reader.html": { declaration: "Multi-Spec SRI App", loadTiming: "Eager SRI + Proxy", transports: "ambient-light + presence + display + continuity" },
  "/app-ai-studio.html": { declaration: "Zero-Spec App", loadTiming: "Dynamic on invoke", transports: "accelerator + local-ai-vision + file-workspace + thermal" },
  "/app-desk-control.html": { declaration: "Zero-Spec App", loadTiming: "Dynamic on invoke", transports: "desktop-shell + biometrics + security-devices + mdns + app-intents" },
};

export const SSR_SKIP_PLAYGROUND_PAGES = new Set([
  "/",
  "/index.html",
  "/about.html",
  "/build.html",
  "/docs.html",
  "/transports.html",
  "/window-api.html",
  "/idl-studio.html",
  "/hf-api-studio.html",
  "/spec-labs.html",
  "/loading.html",
  "/compare-formats.html",
]);

const MICRO_STEP_LABELS = ["1.Parse", "2.Plan", "3.Stream", "4.Verify", "5.Mount"];

const SVG_ICONS = {
  brand: '<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h12"/><path d="M4 10h8"/><path d="M4 14h10"/><path d="M15 11l2 2-2 2"/></svg>',
  menu: '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h14"/><path d="M3 10h14"/><path d="M3 15h14"/></svg>',
  chevron: '<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8l4 4 4-4"/></svg>',
};

function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function normalizePath(rawPath) {
  if (!rawPath) return "/";
  const clean = String(rawPath).split("?")[0].split("#")[0].trim();
  if (!clean || clean === "/" || clean === "/index.html" || clean === "index.html") return "/";
  return clean.startsWith("/") ? clean : `/${clean}`;
}

export function resolveRoute(rawPath) {
  const path = normalizePath(rawPath);
  for (const grp of SSR_NAV_GROUPS) {
    for (const item of grp.items) {
      if (item.variants) {
        const matchedVariant = item.variants.find((v) => normalizePath(v.href) === path);
        if (matchedVariant) {
          return {
            path,
            group: grp.heading,
            title: item.label,
            item,
            variant: matchedVariant,
          };
        }
      }
      if (normalizePath(item.href) === path) {
        return {
          path,
          group: grp.heading,
          title: item.label,
          item,
          variant: item.variants ? item.variants[0] : null,
        };
      }
    }
  }
  return {
    path,
    group: "Workbench",
    title: path === "/loading.html" ? "Runtime Synthesis" : path.replace(/^\//, ""),
    item: null,
    variant: null,
  };
}

function navGroupKey(heading) {
  return String(heading || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function buildSidebarHtml(effectivePath, isLoadingPage) {
  const brandHtml =
    `<a href="/" class="wb-brand" data-wb-nav="true">` +
    `<span class="wb-brand-title"><span class="wb-brand-mark">${SVG_ICONS.brand}</span>spec-runtime</span>` +
    `<span class="wb-brand-sub">CDP Capability Workbench</span>` +
    `</a>`;

  const groupParts = [];
  for (const grp of SSR_NAV_GROUPS) {
    const groupContainsActive = grp.items.some(
      (item) =>
        normalizePath(item.href) === effectivePath ||
        Boolean(item.variants?.some((v) => normalizePath(v.href) === effectivePath)),
    );
    const itemHtmlList = [];
    for (const item of grp.items) {
      const itemHref = normalizePath(item.href);
      const activeVariant = item.variants ? item.variants.find((v) => normalizePath(v.href) === effectivePath) : null;
      const isItemExact = itemHref === effectivePath;
      const isGroupActive = Boolean(activeVariant) || isItemExact;
      const pillText = activeVariant ? activeVariant.label : (item.badge || null);

      const mainClasses = `wb-nav-link${isGroupActive ? " is-active" : ""}${isLoadingPage && isGroupActive ? " is-navigating" : ""}`;
      const mainAriaCurrent = isItemExact ? ' aria-current="page"' : "";
      const mainAriaBusy = isLoadingPage && isGroupActive ? ' aria-busy="true"' : "";
      const pillHtml = pillText ? `<span class="wb-nav-pill">${escapeHtml(pillText)}</span>` : "";

      const mainLink =
        `<a href="${escapeHtml(item.href)}" class="${mainClasses}" data-wb-nav="true" data-route-id="${escapeHtml(item.id)}" data-route-href="${escapeHtml(itemHref)}"${mainAriaCurrent}${mainAriaBusy}>` +
        `<span class="wb-nav-label">${escapeHtml(item.label)}</span>${pillHtml}</a>`;

      let subListHtml = "";
      if (item.variants && item.variants.length > 1) {
        const subLinks = item.variants.map((v) => {
          const vHref = normalizePath(v.href);
          const isVExact = vHref === effectivePath;
          const subCls = `wb-nav-sublink${isVExact ? " is-active" : ""}${isLoadingPage && isVExact ? " is-navigating" : ""}`;
          const subCurrent = isVExact && !isItemExact ? ' aria-current="page"' : "";
          const subBusy = isLoadingPage && isVExact ? ' aria-busy="true"' : "";
          return `<a href="${escapeHtml(v.href)}" class="${subCls}" data-wb-nav="true" data-parent-id="${escapeHtml(item.id)}" data-route-href="${escapeHtml(vHref)}"${subCurrent}${subBusy}>${escapeHtml(v.label)}</a>`;
        });
        subListHtml = `<div class="wb-nav-sublist">${subLinks.join("")}</div>`;
      }

      itemHtmlList.push(`<div class="wb-nav-item">${mainLink}${subListHtml}</div>`);
    }

    if (grp.collapsible) {
      const groupKey = navGroupKey(grp.heading);
      const activeAttr = groupContainsActive ? ' data-nav-active="true"' : "";
      groupParts.push(
        `<details class="wb-nav-details" data-nav-group="${escapeHtml(groupKey)}"${activeAttr} open>` +
          `<summary>${escapeHtml(grp.heading)}</summary>` +
          `<div class="wb-nav-details-body">${itemHtmlList.join("")}</div>` +
          `</details>`,
      );
    } else {
      groupParts.push(
        `<div class="wb-nav-group">` +
          `<div class="wb-nav-heading">${escapeHtml(grp.heading)}</div>` +
          `${itemHtmlList.join("")}` +
          `</div>`,
      );
    }
  }

  const themeBtns = ["auto", "light", "dark"]
    .map((mode) => {
      const label = mode[0].toUpperCase() + mode.slice(1);
      const active = mode === "auto";
      return `<button type="button" class="wb-theme-btn${active ? " is-active" : ""}" aria-pressed="${active ? "true" : "false"}" data-mode="${mode}">${label}</button>`;
    })
    .join("");

  const footerHtml =
    `<div class="wb-sidebar-footer">` +
    `<div class="wb-theme-row"><span class="wb-theme-label">Theme</span>` +
    `<div class="wb-theme-group" role="group" aria-label="Color theme">${themeBtns}</div>` +
    `</div></div>`;

  const navRestoreScript =
    '<script>(function(){try{var raw=localStorage.getItem("wb-nav-groups");if(!raw)return;var st=JSON.parse(raw);if(!st||typeof st!=="object")return;var nodes=document.querySelectorAll("#wb-sidebar details[data-nav-group]");for(var i=0;i<nodes.length;i++){var n=nodes[i];if(n.dataset.navActive==="true")continue;if(st[n.dataset.navGroup]===false)n.open=false;}}catch(e){}})();</script>';

  return `${brandHtml}<nav class="wb-nav" aria-label="Workbench routes">${groupParts.join("")}</nav>${footerHtml}${navRestoreScript}`;
}

function buildTopbarInnerHtml(activeRoute, effectivePath, isLoadingPage, { modelLabel, modelTone, autoConsent, pendingCount, diagnosticsTotal }) {
  const groupText = isLoadingPage ? "Synthesizing" : activeRoute.group;
  const crumbHtml =
    `<div class="wb-crumb">` +
    `<span class="wb-crumb-group">${escapeHtml(groupText)}</span>` +
    `<span class="wb-crumb-sep" aria-hidden="true">/</span>` +
    `<span class="wb-crumb-title">${escapeHtml(activeRoute.title)}</span>` +
    `</div>`;

  let variantHtml = "";
  if (activeRoute.item?.variants?.length > 1) {
    const links = activeRoute.item.variants
      .map((v) => {
        const vHref = normalizePath(v.href);
        const active = vHref === effectivePath;
        const cls = `wb-seg-link${active ? " is-active" : ""}${isLoadingPage && active ? " is-navigating" : ""}`;
        return `<a href="${escapeHtml(v.href)}" class="${cls}" data-wb-nav="true" data-route-href="${escapeHtml(vHref)}"${active ? ' aria-current="page"' : ""}>${escapeHtml(v.label)}</a>`;
      })
      .join("");
    variantHtml = `<div class="wb-variant-switch" role="navigation" aria-label="Implementation variants">${links}</div>`;
  }

  const navStatusHtml =
    `<span class="wb-nav-status"${isLoadingPage ? "" : " hidden"} role="status" aria-live="polite">` +
    `<span class="wb-dot accent"></span>` +
    `<span>${isLoadingPage ? escapeHtml(`Synthesizing ${activeRoute.title}...`) : ""}</span>` +
    `</span>`;

  const topbarLeft =
    `<div class="wb-topbar-left">` +
    `<button type="button" class="wb-menu-btn" aria-label="Toggle navigation" aria-controls="wb-sidebar" aria-expanded="false" title="Toggle sidebar menu (Cmd/Ctrl+B)">${SVG_ICONS.menu}</button>` +
    crumbHtml +
    variantHtml +
    navStatusHtml +
    `</div>`;

  const permDotClass = autoConsent ? "wb-dot ok" : pendingCount > 0 ? "wb-dot warn" : "wb-dot accent";
  const permLabel = autoConsent ? "Perms: Auto" : "Perms: Prompt";
  const permWrap =
    `<div class="wb-perm-wrap">` +
    `<button type="button" class="wb-perm-trigger" aria-haspopup="dialog" aria-expanded="false" aria-label="Manage host transport permissions" title="Manage host transport permissions and auto-grant mode">` +
    `<span class="${permDotClass}"></span><span class="wb-perm-trigger-text">${escapeHtml(permLabel)}</span>${SVG_ICONS.chevron}` +
    `</button>` +
    `</div>`;

  const modelDotClass = modelTone === "ok" ? "wb-dot ok" : modelTone === "warn" ? "wb-dot warn" : "wb-dot";
  const modelWrap =
    `<div class="wb-model-wrap">` +
    `<button type="button" class="wb-model-trigger" aria-haspopup="dialog" aria-expanded="false" title="Configure synthesis LLM provider and cache">` +
    `<span class="${modelDotClass}"></span><span class="wb-model-trigger-text">${escapeHtml(modelLabel)}</span>${SVG_ICONS.chevron}` +
    `</button>` +
    `</div>`;

  const diagCountClass = diagnosticsTotal > 0 ? "wb-insp-count" : "wb-insp-count is-zero";
  const diagCountText = diagnosticsTotal > 0 ? String(diagnosticsTotal) : "0";
  const toggles =
    `<div class="wb-inspector-toggles" role="group" aria-label="Runtime inspector panels">` +
    `<button type="button" class="wb-insp-btn wb-insp-stream-btn" title="Live Synthesis Stream" aria-label="Live Stream">` +
    `<span class="wb-dot ok"></span><span class="wb-insp-stream-label">Stream</span><span class="wb-insp-stream-timer" hidden></span>` +
    `</button>` +
    `<button type="button" class="wb-insp-btn" title="Declared Specs &amp; Source Code">Code</button>` +
    `<button type="button" class="wb-insp-btn" title="Provenance &amp; Verification" aria-label="Provenance">Prov<span class="wb-insp-count is-zero">0</span></button>` +
    `<button type="button" class="wb-insp-btn" title="Browser &amp; Transport Diagnostics" aria-label="Diagnostics">Diag<span class="${diagCountClass}">${escapeHtml(diagCountText)}</span></button>` +
    `<button type="button" class="wb-insp-btn" title="AI Assist Copilot (Cmd/Ctrl+K)" aria-label="AI Assist">AI</button>` +
    `</div>`;

  return `${topbarLeft}<div class="wb-topbar-right">${permWrap}${modelWrap}${toggles}</div>`;
}

function buildStatusAndConsentHtml(pendingConsents) {
  const hasPending = Array.isArray(pendingConsents) && pendingConsents.length > 0;
  const microSteps = MICRO_STEP_LABELS.map((lbl) => `<span class="wb-micro-step">${escapeHtml(lbl)}</span>`).join("");

  const statusStrip =
    `<div class="wb-status-strip" id="wb-status-strip" role="status" aria-live="polite"${hasPending ? " hidden" : ""}>` +
    `<div class="wb-status-left"><span class="badge ok">Idle</span><span class="wb-status-desc">Runtime ready — trigger a demo, WebIDL synthesis, or window.api.* call.</span></div>` +
    `<div class="wb-status-right"><div class="wb-micro-steps" aria-label="Synthesis pipeline steps">${microSteps}</div>` +
    `<button type="button" class="wb-btn-sm">Watch Stream</button></div>` +
    `</div>`;

  const first = hasPending ? pendingConsents[0] : null;
  const consentMsg = first
    ? `<span class="badge warn">Consent Needed</span><span>Allow ${escapeHtml(first.origin || "this origin")} to access host transport </span><code>${escapeHtml(first.transport || "")}</code><span>?</span>`
    : "";

  const consentBar =
    `<div class="wb-consent-bar" id="wb-consent-bar" role="alert"${hasPending ? "" : " hidden"}>` +
    `<div class="wb-consent-bar-msg">${consentMsg}</div>` +
    `<div class="wb-consent-bar-actions">` +
    `<button type="button" class="primary wb-btn-sm">Allow Once</button>` +
    `<button type="button" class="wb-btn-sm">Allow All (Auto-Grant)</button>` +
    `<button type="button" class="wb-btn-sm">Deny</button>` +
    `</div>` +
    `</div>`;

  return statusStrip + consentBar;
}

function buildFlowRailHtml(effectivePath, rawPage) {
  const meta = SSR_PAGE_FLOW_META[effectivePath] ||
    SSR_PAGE_FLOW_META[rawPage] || {
      declaration: "Workbench Page",
      loadTiming: "Standard",
      transports: "auto",
    };

  return (
    `<details class="wb-flow-compact" id="wb-flow-rail" aria-label="Page execution flow">` +
    `<summary><strong>${escapeHtml(meta.declaration)}</strong><span>·</span><span>${escapeHtml(meta.loadTiming)}</span><span>·</span><span>Idle</span></summary>` +
    `<div class="wb-flow-compact-body"></div>` +
    `</details>`
  );
}

function preSelectTabAttributes(html, tabAttr, panelAttr, validTabs, requestedTab) {
  if (!requestedTab || !validTabs.includes(requestedTab)) return html;

  let out = html.replace(
    new RegExp(`(<button\\b[^>]*\\b${tabAttr}=")([^"]+)("[^>]*>)`, "g"),
    (full, prefix, tabId, suffix) => {
      const isMatch = tabId === requestedTab;
      let tag = prefix + tabId + suffix;
      tag = tag.replace(/\s+aria-selected="(?:true|false)"/, "");
      tag = tag.replace(/class="([^"]*)"/, (_m, cls) => {
        const nextCls = cls
          .split(/\s+/)
          .filter((c) => c && c !== "is-active")
          .concat(isMatch ? ["is-active"] : [])
          .join(" ");
        return `class="${nextCls}"`;
      });
      return tag.replace(/>$/, ` aria-selected="${isMatch ? "true" : "false"}">`);
    },
  );

  out = out.replace(
    new RegExp(`(<section\\b[^>]*\\b${panelAttr}=")([^"]+)("[^>]*>)`, "g"),
    (_full, prefix, panelId, suffix) => {
      const isMatch = panelId === requestedTab;
      let cleanedSuffix = suffix.replace(/\s+hidden(?:="[^"]*")?/g, "");
      if (!isMatch) {
        cleanedSuffix = cleanedSuffix.replace(/>$/, " hidden>");
      }
      return `${prefix}${panelId}${cleanedSuffix}`;
    },
  );

  return out;
}

export function renderWorkbenchSsrHtml(
  rawHtml,
  {
    pathname = "/",
    searchParams = null,
    providerInfo = null,
    autoConsent = false,
    pendingConsents = [],
    diagnosticsTotal = 0,
  } = {},
) {
  if (typeof rawHtml !== "string" || !rawHtml.includes('id="wb-sidebar"') || !rawHtml.includes('id="wb-topbar"')) {
    return rawHtml;
  }

  const bodyPageMatch = /<body[^>]*\bdata-page="([^"]+)"/i.exec(rawHtml);
  const rawPage = normalizePath(bodyPageMatch?.[1] || pathname || "/");
  const isLoadingPage = rawPage === "/loading.html";
  let effectivePath = rawPage;
  if (isLoadingPage && searchParams) {
    const rawTarget = searchParams.get("target") || "/";
    if (rawTarget.startsWith("/") && !rawTarget.startsWith("//")) {
      effectivePath = normalizePath(rawTarget);
    }
  }
  const activeRoute = resolveRoute(effectivePath);

  const modelLabel =
    providerInfo && providerInfo.provider && providerInfo.model
      ? `${providerInfo.provider}/${providerInfo.model}`
      : "Model: loading...";
  const modelTone = providerInfo?.provider ? (providerInfo.provider === "mock" ? "warn" : "ok") : "";
  const diagTotal = Math.max(0, Number(diagnosticsTotal || 0));

  let html = rawHtml;

  // 1. Inject synchronous theme & sidebar pre-paint initializer + cross-document render blocker before </head>
  const headInjection = [
    '<script>(function(){try{var d=document.documentElement;var t=localStorage.getItem("wb-theme");if(t==="light"||t==="dark"){d.dataset.theme=t;}if(localStorage.getItem("wb-sidebar-collapsed")==="1"){d.dataset.sidebar="collapsed";}}catch(e){}})();</script>',
    '<link rel="expect" href="#wb-topbar" blocking="render">',
  ].join("\n  ");
  html = html.replace("</head>", `  ${headInjection}\n</head>`);

  // 2. Populate static/SSR sidebar markup
  const sidebarInner = buildSidebarHtml(effectivePath, isLoadingPage);
  html = html.replace(
    /(<aside\b[^>]*\bid="wb-sidebar"[^>]*>)([\s\S]*?)(<\/aside>)/i,
    (_m, open, _inner, close) => `${open}${sidebarInner}${close}`,
  );

  // 3. Populate SSR topbar markup + hydration dataset
  const topbarInner = buildTopbarInnerHtml(activeRoute, effectivePath, isLoadingPage, {
    modelLabel,
    modelTone,
    autoConsent: Boolean(autoConsent),
    pendingCount: Array.isArray(pendingConsents) ? pendingConsents.length : 0,
    diagnosticsTotal: diagTotal,
  });
  const topbarAttrs =
    ` data-ssr-model="${escapeHtml(modelLabel)}"` +
    ` data-ssr-model-tone="${escapeHtml(modelTone)}"` +
    ` data-ssr-perm-auto="${autoConsent ? "true" : "false"}"` +
    ` data-ssr-diag-total="${diagTotal}"`;
  html = html.replace(
    /(<header\b[^>]*\bid="wb-topbar"[^>]*)(>)([\s\S]*?)(<\/header>)/i,
    (_m, openStart, openEnd, _inner, close) => `${openStart}${topbarAttrs}${openEnd}${topbarInner}${close}`,
  );

  // 4. Insert Status Strip & Consent Bar immediately before <div class="wb-stage">
  if (!html.includes('id="wb-status-strip"')) {
    const stripAndConsent = buildStatusAndConsentHtml(pendingConsents);
    html = html.replace(/(<div\b[^>]*\bclass="[^"]*\bwb-stage\b[^"]*"[^>]*>)/i, `${stripAndConsent}\n      $1`);
  }

  // 5. Insert compact execution flow rail at top of <main class="wb-main...">
  if (!html.includes('id="wb-flow-rail"')) {
    const flowHtml = buildFlowRailHtml(effectivePath, rawPage);
    html = html.replace(/(<main\b[^>]*\bclass="[^"]*\bwb-main\b[^"]*"[^>]*>)/i, `$1\n          ${flowHtml}`);
  }

  // 5B. Pre-reserve API playground slot before #provenance-panel to eliminate CLS on deferred module load
  if (!SSR_SKIP_PLAYGROUND_PAGES.has(rawPage) && html.includes('id="provenance-panel"') && !html.includes('id="api-playground-mount"')) {
    html = html.replace(
      /(<section\b[^>]*\bid="provenance-panel")/i,
      '<section id="api-playground-mount" class="api-pg-slot"></section>\n          $1',
    );
  }

  // 6. Pre-select ?tab= on multi-tab workbench pages to avoid a 1-2 frame tab swap flash
  const requestedTab = searchParams?.get("tab") || "";
  if (requestedTab) {
    if (rawPage === "/os-capabilities.html") {
      html = preSelectTabAttributes(
        html,
        "data-os-tab",
        "data-os-panel",
        ["compute", "discovery", "security", "ai-files", "specialists", "builder"],
        requestedTab,
      );
    } else if (rawPage === "/spec-labs.html") {
      html = preSelectTabAttributes(
        html,
        "data-lab-tab",
        "data-lab-panel",
        ["sim", "interop", "bakeoff", "audit", "graduate", "surfaces", "devrel"],
        requestedTab,
      );
    }
  }

  // 7. Remove hidden from #wb-inspector when ?inspector=<tab> requests an initial tab (zero-CLS)
  const requestedInspector = searchParams?.get("inspector") || "";
  if (["stream", "code", "provenance", "diagnostics", "ai"].includes(requestedInspector)) {
    html = html.replace(
      /(<aside\b[^>]*\bid="wb-inspector"[^>]*?)\s+hidden(?:="")?([^>]*>)/i,
      "$1$2",
    );
  }

  return html;
}
