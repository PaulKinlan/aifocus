// Interactive Model Gap dashboard for /stats/.
// Reads /model-gap.json and mounts a responsive cutoff-to-Chrome-release SVG
// timeline alongside a searchable, category-filterable missed-features explorer.
// Builds every element via DOM/SVG APIs (zero markup sinks).

import { safeHref } from "./safe-href.js";
import {
  FEATURE_CATEGORIES,
  computeModelGaps,
  filterMissedFeatures,
  filterModels,
} from "./stats-model-gap-data.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const PILL_PREVIEW_LIMIT = 10;

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) node.setAttribute(k, String(v));
  }
  if (text != null) node.textContent = text;
  return node;
}

function domEl(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === "class") node.className = String(v);
    else if (k === "text") node.textContent = String(v);
    else if (k === "hidden") node.hidden = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child != null) node.append(child);
  }
  return node;
}

function fmtShortUTC(ms) {
  const d = new Date(ms);
  return `${MONTHS_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function fmtAxisUTC(ms) {
  const d = new Date(ms);
  return `${MONTHS_SHORT[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(2)}`;
}

function fmtCompactCutoff(ms) {
  const d = new Date(ms);
  return `${MONTHS_SHORT[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`;
}

function fmtFullUTC(ms) {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function updateKpis(scopeRoot, computed) {
  if (!scopeRoot) return;
  const setKpi = (key, value, sub) => {
    const card = scopeRoot.querySelector(`[data-mg-kpi="${key}"]`);
    if (!card) return;
    const valEl = card.querySelector(".kpi-value");
    const subEl = card.querySelector(".kpi-sub");
    if (valEl && value != null) valEl.textContent = value;
    if (subEl && sub != null) subEl.textContent = sub;
  };

  if (computed.currentChrome) {
    setKpi(
      "chrome",
      `Chrome ${computed.currentChrome.m}`,
      `as of ${fmtFullUTC(Date.parse(computed.currentChrome.date + "T00:00:00Z"))}`,
    );
  }
  const freshest = computed.summary.freshestModel;
  if (freshest) {
    setKpi(
      "freshest",
      `${freshest.missedReleases} rel · ${freshest.missedFeatures} feat`,
      `${freshest.model} (${freshest.cutoffLabel})`,
    );
  }
  const oldest = computed.summary.oldestModel;
  if (oldest) {
    setKpi(
      "oldest",
      `${oldest.missedReleases} rel · ${oldest.missedFeatures} feat`,
      `${oldest.model} (${oldest.cutoffLabel})`,
    );
  }
  if (computed.cadenceShiftDate) {
    setKpi("pace", "Every 2 wks", "Chrome stable cadence from M153 (Sep 2026)");
  }
}

export async function setupModelGap(mount) {
  const cardRoot = mount.closest(".stat-card") || mount;
  let doc;
  try {
    const res = await fetch("/model-gap.json", { credentials: "omit" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    doc = await res.json();
  } catch (err) {
    const note = mount.querySelector("[data-mg-status]");
    if (note) {
      note.textContent = `Interactive timeline could not load (${err && err.message ? err.message : "network error"}); showing static flagship summary.`;
      note.hidden = false;
    }
    return;
  }

  const computed = computeModelGaps(doc);
  updateKpis(cardRoot, computed);

  const defaultModel =
    computed.models.find((m) => m.model === "Claude Opus 5.5") ||
    computed.summary.freshestModel ||
    computed.models[0];

  const state = {
    scope: "flagships",
    vendor: "all",
    sort: "vendor",
    selectedModel: defaultModel ? defaultModel.model : "",
    query: "",
    category: "all",
  };

  const fallback = mount.querySelector("[data-mg-fallback]");
  if (fallback) fallback.hidden = true;

  const app = domEl("div", { class: "mg-app" });

  // Toolbar: scope toggle, vendor filter, sort order.
  const toolbar = domEl("div", { class: "mg-toolbar" });

  const scopeGroup = domEl("div", { class: "mg-segmented", role: "group", "aria-label": "Model scope" });
  const btnFlagships = domEl("button", {
    type: "button",
    class: "mg-seg-btn",
    "aria-pressed": "true",
    text: `Flagships (${computed.summary.flagshipCount})`,
  });
  const btnAll = domEl("button", {
    type: "button",
    class: "mg-seg-btn",
    "aria-pressed": "false",
    text: `All models (${computed.summary.totalModels})`,
  });
  scopeGroup.append(btnFlagships, btnAll);

  const vendorWrap = domEl("div", { class: "mg-control" });
  const vendorLabel = domEl("label", { for: "mg-vendor-select", text: "Vendor" });
  const vendorSelect = domEl("select", { id: "mg-vendor-select" });
  vendorSelect.append(domEl("option", { value: "all", text: "All vendors" }));
  for (const v of computed.summary.vendors) {
    vendorSelect.append(domEl("option", { value: v, text: v }));
  }
  vendorWrap.append(vendorLabel, vendorSelect);

  const sortWrap = domEl("div", { class: "mg-control" });
  const sortLabel = domEl("label", { for: "mg-sort-select", text: "Order" });
  const sortSelect = domEl("select", { id: "mg-sort-select" });
  sortSelect.append(
    domEl("option", { value: "vendor", text: "By vendor" }),
    domEl("option", { value: "freshest", text: "Smallest gap first" }),
    domEl("option", { value: "stalest", text: "Largest gap first" }),
  );
  sortWrap.append(sortLabel, sortSelect);

  const filtersRight = domEl("div", { class: "mg-toolbar-filters" }, [vendorWrap, sortWrap]);
  toolbar.append(scopeGroup, filtersRight);

  // Legend row
  const legend = domEl("div", { class: "mg-legend" }, [
    domEl("span", { class: "mg-legend-item" }, [
      domEl("span", { class: "mg-swatch mg-swatch--chrome", "aria-hidden": "true" }),
      "Chrome stable release",
    ]),
    domEl("span", { class: "mg-legend-item" }, [
      domEl("span", { class: "mg-swatch mg-swatch--cutoff", "aria-hidden": "true" }),
      "Model knowledge cutoff",
    ]),
    domEl("span", { class: "mg-legend-item" }, [
      domEl("span", { class: "mg-swatch mg-swatch--gap", "aria-hidden": "true" }),
      "Shipped platform gap",
    ]),
    domEl("span", { class: "mg-legend-hint", text: "Click any row to inspect missed features" }),
  ]);

  // SVG Timeline host
  const timelineWrap = domEl("div", {
    class: "mg-timeline-wrap",
    tabindex: "0",
    role: "region",
    "aria-label": "Model knowledge cutoffs versus Chrome stable releases",
  });
  const tip = domEl("div", { class: "chart-tip mg-tip", role: "tooltip", hidden: true });
  timelineWrap.append(tip);

  // Inspector panel
  const inspector = domEl("section", { class: "mg-inspector", "aria-label": "Missed Chrome releases and features" });
  const inspectorHead = domEl("div", { class: "mg-inspector-head" });
  const modelControl = domEl("div", { class: "mg-inspector-picker" });
  const modelLabel = domEl("label", { for: "mg-model-select", text: "Inspecting model:" });
  const modelSelect = domEl("select", { id: "mg-model-select" });
  for (const vendor of computed.summary.vendors) {
    const optgroup = domEl("optgroup", { label: vendor });
    for (const mdl of computed.models.filter((x) => x.vendor === vendor)) {
      optgroup.append(
        domEl("option", {
          value: mdl.model,
          text: `${mdl.model} (${mdl.missedReleases} rel, ${mdl.missedFeatures} feat)`,
        }),
      );
    }
    modelSelect.append(optgroup);
  }
  modelControl.append(modelLabel, modelSelect);

  const cardLinkWrap = domEl("div", { class: "mg-inspector-links" });
  inspectorHead.append(modelControl, cardLinkWrap);

  const leadPara = domEl("p", { class: "mg-inspector-lead" });

  // Feature filter controls
  const filterBar = domEl("div", { class: "mg-filter-bar" });
  const searchLabel = domEl("label", {
    for: "mg-feature-search",
    class: "visually-hidden",
    text: "Filter missed Chrome features",
  });
  const searchInput = domEl("input", {
    id: "mg-feature-search",
    type: "search",
    placeholder: "Filter missed features (e.g. webgpu, anchor, prompt, css)...",
    autocomplete: "off",
  });

  const catGroup = domEl("div", { class: "mg-cat-pills", role: "group", "aria-label": "Feature categories" });
  const catButtons = new Map();
  for (const cat of FEATURE_CATEGORIES) {
    const btn = domEl("button", {
      type: "button",
      class: "mg-cat-btn",
      "aria-pressed": cat.id === state.category ? "true" : "false",
      text: cat.label,
    });
    btn.addEventListener("click", () => {
      state.category = cat.id;
      for (const [id, b] of catButtons) {
        b.setAttribute("aria-pressed", id === state.category ? "true" : "false");
      }
      renderInspector();
    });
    catButtons.set(cat.id, btn);
    catGroup.append(btn);
  }
  filterBar.append(searchLabel, searchInput, catGroup);

  const filterStatus = domEl("p", {
    class: "mg-filter-status",
    role: "status",
    "aria-live": "polite",
  });

  const releaseList = domEl("div", { class: "mg-release-list" });
  inspector.append(inspectorHead, leadPara, filterBar, filterStatus, releaseList);

  app.append(toolbar, legend, timelineWrap, inspector);
  mount.append(app);

  function getSelectedModelObj() {
    return computed.models.find((m) => m.model === state.selectedModel) || computed.models[0];
  }

  function visibleModels() {
    const list = filterModels(computed.models, state);
    if (!list.length) return [];
    return list;
  }

  function showTipAt(cssX, cssY, titleText, subText) {
    tip.textContent = "";
    tip.append(domEl("b", { text: titleText }));
    if (subText) tip.append(domEl("div", { class: "mg-tip-sub", text: subText }));
    tip.hidden = false;
    const wrapW = timelineWrap.clientWidth || 680;
    const tipW = tip.offsetWidth || 180;
    const tipH = tip.offsetHeight || 40;
    const scrollL = timelineWrap.scrollLeft || 0;
    const left = Math.max(scrollL + 8, Math.min(scrollL + wrapW - tipW - 8, cssX + 12));
    const top = Math.max(8, cssY - tipH - 10);
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function hideTip() {
    tip.hidden = true;
  }

  function renderTimeline() {
    const models = visibleModels();
    const existingSvg = timelineWrap.querySelector("svg");
    if (existingSvg) existingSvg.remove();
    hideTip();

    if (!models.length) {
      const empty = domEl("p", { class: "mg-empty", text: "No models match this filter." });
      const prevEmpty = timelineWrap.querySelector(".mg-empty");
      if (prevEmpty) prevEmpty.remove();
      timelineWrap.prepend(empty);
      return;
    }
    const prevEmpty = timelineWrap.querySelector(".mg-empty");
    if (prevEmpty) prevEmpty.remove();

    const hostW = timelineWrap.clientWidth || 760;
    const W = Math.max(680, hostW);
    const LEFT = 194;
    const RIGHT = 114;
    const PLOT = W - LEFT - RIGHT;
    const AXIS_Y = 16;
    const CHROME_Y = 54;
    const TOP = 94;
    const ROW_H = 28;
    const GROUP_GAP = 10;
    const BOTTOM = 18;

    const minCut = models.reduce((min, m) => (m.cutoffMs < min ? m.cutoffMs : min), computed.referenceMs);
    const xMin = minCut - 24 * 86400000;
    const xMax = computed.referenceMs + 18 * 86400000;
    const xAt = (ms) => LEFT + ((ms - xMin) / (xMax - xMin || 1)) * PLOT;

    const rows = [];
    let cursor = TOP;
    let lastVendor = null;
    for (const mdl of models) {
      const showVendorHeader = state.sort === "vendor" && mdl.vendor !== lastVendor;
      if (lastVendor !== null && showVendorHeader) cursor += GROUP_GAP;
      rows.push({
        m: mdl,
        y: cursor + ROW_H / 2,
        vendorStart: showVendorHeader ? mdl.vendor : null,
      });
      cursor += ROW_H;
      lastVendor = mdl.vendor;
    }
    const H = cursor + BOTTOM;

    const svg = svgEl("svg", {
      viewBox: `0 0 ${W} ${H}`,
      width: W,
      height: H,
      role: "img",
      "aria-label": "Model knowledge cutoffs versus Chrome stable releases timeline",
    });

    const defs = svgEl("defs");
    const grad = svgEl("linearGradient", { id: "mg-gap-grad", x1: "0", y1: "0", x2: "1", y2: "0" });
    grad.append(
      svgEl("stop", { offset: "0%", "stop-color": "var(--mg-bar-start)" }),
      svgEl("stop", { offset: "100%", "stop-color": "var(--mg-bar-end)" }),
    );
    defs.append(grad);
    svg.append(defs);

    const refX = xAt(computed.referenceMs);

    // Shaded 2-week release cadence band (M153+, Sep 2026)
    if (computed.cadenceShiftDateMs && computed.cadenceShiftDateMs >= xMin && computed.cadenceShiftDateMs < computed.referenceMs) {
      const shiftX = xAt(computed.cadenceShiftDateMs);
      svg.append(
        svgEl("rect", {
          x: shiftX,
          y: AXIS_Y + 10,
          width: Math.max(1, refX - shiftX),
          height: H - BOTTOM - (AXIS_Y + 10),
          fill: "var(--mg-cadence-band)",
        }),
      );
      if (refX - shiftX > 48) {
        svg.append(
          svgEl(
            "text",
            {
              x: (shiftX + refX) / 2,
              y: AXIS_Y + 22,
              "text-anchor": "middle",
              class: "mg-svg-cadence",
            },
            "2-wk cycle (M153+)",
          ),
        );
      }
    }

    // Quarter gridlines & axis dates
    const minDate = new Date(xMin);
    let q = Date.UTC(minDate.getUTCFullYear(), Math.floor(minDate.getUTCMonth() / 3) * 3, 1);
    let lastAxisLabelX = -Infinity;
    while (q <= xMax) {
      const qx = xAt(q);
      if (qx >= LEFT - 1) {
        const d = new Date(q);
        const isYear = d.getUTCMonth() === 0;
        svg.append(
          svgEl("line", {
            x1: qx,
            y1: AXIS_Y + 8,
            x2: qx,
            y2: H - BOTTOM,
            stroke: isYear ? "var(--viz-axis)" : "var(--viz-grid)",
            "stroke-opacity": isYear ? "0.45" : "1",
            "stroke-width": 1,
          }),
        );
        if ((isYear || d.getUTCMonth() === 6) && qx - lastAxisLabelX >= 48 && Math.abs(qx - refX) > 36) {
          svg.append(
            svgEl(
              "text",
              {
                x: qx,
                y: AXIS_Y,
                "text-anchor": "middle",
                class: isYear ? "mg-svg-axis mg-svg-axis--year" : "mg-svg-axis",
              },
              fmtAxisUTC(q),
            ),
          );
          lastAxisLabelX = qx;
        }
      }
      const nextD = new Date(q);
      q = Date.UTC(nextD.getUTCFullYear(), nextD.getUTCMonth() + 3, 1);
    }

    // Reference date line
    svg.append(
      svgEl("line", {
        x1: refX,
        y1: AXIS_Y + 8,
        x2: refX,
        y2: H - BOTTOM,
        stroke: "var(--mg-today)",
        "stroke-width": 1.5,
        "stroke-dasharray": "3 3",
      }),
    );
    svg.append(
      svgEl(
        "text",
        { x: refX, y: AXIS_Y, "text-anchor": "middle", class: "mg-svg-today" },
        fmtShortUTC(computed.referenceMs),
      ),
    );

    // Chrome stable track
    svg.append(
      svgEl(
        "text",
        { x: LEFT - 10, y: CHROME_Y + 4, "text-anchor": "end", class: "mg-svg-chrome-title" },
        "Chrome stable",
      ),
    );
    svg.append(
      svgEl("line", {
        x1: LEFT,
        y1: CHROME_Y,
        x2: refX,
        y2: CHROME_Y,
        stroke: "var(--mg-chrome-track)",
        "stroke-width": 2.5,
        "stroke-linecap": "round",
      }),
    );

    const visibleMilestones = computed.milestones.filter((ms) => ms.dateMs >= xMin);
    const tierLastX = [-Infinity, -Infinity];
    visibleMilestones.forEach((ms, idx) => {
      const cx = xAt(ms.dateMs);
      const tier = idx % 2;
      const ly = CHROME_Y + (tier === 0 ? 15 : 26);

      if (cx - tierLastX[tier] >= 18) {
        svg.append(
          svgEl("line", {
            x1: cx,
            y1: CHROME_Y + 4,
            x2: cx,
            y2: ly - 8,
            stroke: "var(--mg-chrome-track)",
            "stroke-width": 1,
          }),
        );
        svg.append(
          svgEl("text", { x: cx, y: ly, "text-anchor": "middle", class: "mg-svg-mstone" }, String(ms.m)),
        );
        tierLastX[tier] = cx;
      }

      const dot = svgEl("circle", {
        cx,
        cy: CHROME_Y,
        r: 3.5,
        fill: "var(--mg-chrome)",
      });
      const hit = svgEl("circle", {
        cx,
        cy: CHROME_Y,
        r: 8,
        fill: "transparent",
        class: "mg-tip-target",
        tabindex: "0",
        role: "img",
        "aria-label": `Chrome ${ms.m} (${fmtFullUTC(ms.dateMs)}): ${ms.features.length} shipped features`,
      });
      hit.append(svgEl("title", {}, `Chrome ${ms.m} (${fmtFullUTC(ms.dateMs)}) · ${ms.features.length} features`));
      const showMsTip = (ev) => {
        const xPos = ev && typeof ev.offsetX === "number" ? ev.offsetX : cx;
        const yPos = ev && typeof ev.offsetY === "number" ? ev.offsetY : CHROME_Y;
        showTipAt(
          xPos,
          yPos,
          `Chrome ${ms.m}`,
          `${fmtFullUTC(ms.dateMs)} · ${ms.features.length} shipped features`,
        );
      };
      hit.addEventListener("pointermove", showMsTip);
      hit.addEventListener("focus", () => showTipAt(cx, CHROME_Y, `Chrome ${ms.m}`, `${fmtFullUTC(ms.dateMs)} · ${ms.features.length} features`));
      hit.addEventListener("pointerleave", hideTip);
      hit.addEventListener("blur", hideTip);
      svg.append(dot, hit);
    });

    // Model rows
    for (const row of rows) {
      const m = row.m;
      const y = row.y;
      const cutX = xAt(m.cutoffMs);
      const isSelected = m.model === state.selectedModel;

      const rowGroup = svgEl("g", {
        class: isSelected ? "mg-row mg-row--selected" : "mg-row",
        role: "button",
        tabindex: "0",
        "aria-pressed": isSelected ? "true" : "false",
        "aria-label": `${m.model} (${m.vendor}, cutoff ${m.cutoffLabel}): ${m.missedReleases} Chrome releases and ${m.missedFeatures} features behind`,
      });

      const rowBg = svgEl("rect", {
        x: 0,
        y: y - ROW_H / 2,
        width: W,
        height: ROW_H,
        rx: 4,
        fill: isSelected ? "var(--mg-row-selected)" : "transparent",
        class: "mg-row-bg",
      });
      rowGroup.append(rowBg);

      if (isSelected) {
        rowGroup.append(
          svgEl("rect", {
            x: 0,
            y: y - ROW_H / 2 + 2,
            width: 3,
            height: ROW_H - 4,
            rx: 1.5,
            fill: "var(--mg-bar-end)",
          }),
        );
      }

      if (row.vendorStart) {
        rowGroup.append(
          svgEl("text", { x: 8, y: y + 3.5, class: "mg-svg-vendor" }, row.vendorStart),
        );
      }

      // Baseline track across plot window
      rowGroup.append(
        svgEl("line", {
          x1: LEFT,
          y1: y,
          x2: refX,
          y2: y,
          stroke: "var(--viz-grid)",
          "stroke-width": 1,
        }),
      );

      // Gap bar from cutoff to reference date
      const barW = Math.max(2, refX - cutX);
      rowGroup.append(
        svgEl("rect", {
          x: cutX,
          y: y - 5,
          width: barW,
          height: 10,
          rx: 3,
          fill: "url(#mg-gap-grad)",
          opacity: isSelected ? "1" : "0.72",
        }),
      );

      // Milestone ticks along the gap bar for visual precision
      for (const ms of m.missedMilestones) {
        const mx = xAt(ms.dateMs);
        rowGroup.append(
          svgEl("line", {
            x1: mx,
            y1: y - 5,
            x2: mx,
            y2: y + 5,
            stroke: "var(--background)",
            "stroke-opacity": isSelected ? "0.7" : "0.45",
            "stroke-width": 1,
          }),
        );
      }

      // Cutoff marker
      rowGroup.append(
        svgEl("circle", {
          cx: cutX,
          cy: y,
          r: isSelected ? 5 : 4,
          fill: "var(--color)",
          stroke: "var(--background)",
          "stroke-width": 1.5,
        }),
      );

      // Model label + subtle cutoff tag
      rowGroup.append(
        svgEl(
          "text",
          {
            x: LEFT - 10,
            y: y + 3.5,
            "text-anchor": "end",
            class: isSelected ? "mg-svg-model mg-svg-model--selected" : "mg-svg-model",
          },
          `${m.model} (${fmtCompactCutoff(m.cutoffMs)})`,
        ),
      );

      // Right-hand gap readout
      rowGroup.append(
        svgEl(
          "text",
          {
            x: refX + 10,
            y: y + 3.5,
            class: isSelected ? "mg-svg-readout mg-svg-readout--selected" : "mg-svg-readout",
          },
          `${m.missedReleases} rel · ${m.missedFeatures} feat`,
        ),
      );

      const selectThis = () => {
        if (state.selectedModel === m.model) return;
        state.selectedModel = m.model;
        modelSelect.value = m.model;
        renderTimeline();
        renderInspector();
      };
      rowGroup.addEventListener("click", selectThis);
      rowGroup.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          selectThis();
        }
      });
      rowGroup.addEventListener("pointermove", (ev) => {
        showTipAt(
          ev.offsetX,
          ev.offsetY,
          `${m.model} (${m.vendor})`,
          `Cutoff: ${m.cutoffLabel} · ${m.missedReleases} Chrome releases, ${m.missedFeatures} shipped features behind`,
        );
      });
      rowGroup.addEventListener("pointerleave", hideTip);

      svg.append(rowGroup);
    }

    timelineWrap.prepend(svg);
  }

  function renderInspector() {
    const selected = getSelectedModelObj();
    if (!selected) return;
    modelSelect.value = selected.model;

    cardLinkWrap.textContent = "";
    const cardHref = safeHref(selected.card);
    if (cardHref) {
      const a = domEl("a", {
        class: "mg-card-link",
        target: "_blank",
        rel: "noopener noreferrer",
        text: "Published model card ↗",
      });
      a.href = cardHref;
      cardLinkWrap.append(a);
    }

    leadPara.textContent = "";
    leadPara.append(
      "Not in ",
      domEl("strong", { text: selected.model }),
      ` (published cutoff ${selected.cutoffLabel}): `,
      domEl("strong", { text: String(selected.missedReleases) }),
      ` Chrome stable releases and `,
      domEl("strong", { text: String(selected.missedFeatures) }),
      " shipped ChromeStatus features landed afterwards.",
    );

    const filtered = filterMissedFeatures(selected.missedMilestones, {
      query: state.query,
      category: state.category,
    });

    if (filtered.filtered) {
      const catLabel =
        (FEATURE_CATEGORIES.find((c) => c.id === state.category) || {}).label || "Filtered";
      const qNote = state.query.trim() ? ` matching "${state.query.trim()}"` : "";
      filterStatus.textContent = `Showing ${filtered.totalMatches} of ${filtered.totalAllFeatures} shipped features (${catLabel}${qNote}) across ${filtered.releases.length} releases.`;
    } else {
      filterStatus.textContent = `Showing all ${filtered.totalAllFeatures} shipped features across ${filtered.releases.length} Chrome stable releases (newest first).`;
    }

    releaseList.textContent = "";
    if (!filtered.releases.length) {
      releaseList.append(
        domEl("p", {
          class: "mg-empty-list",
          text: "No missed Chrome features matched that filter for this model.",
        }),
      );
      return;
    }

    for (const ms of filtered.releases) {
      const card = domEl("div", { class: "mg-release-item" });
      const header = domEl("div", { class: "mg-release-header" }, [
        domEl("strong", { text: `Chrome ${ms.m}` }),
        domEl("span", {
          class: "mg-release-meta",
          text: `${fmtShortUTC(ms.dateMs)} · ${
            filtered.filtered
              ? `${ms.features.length} of ${ms.totalCount} features`
              : `${ms.totalCount} features`
          }`,
        }),
      ]);
      card.append(header);

      const ul = domEl("ul", { class: "mg-feature-pills" });
      const initialLimit = filtered.filtered ? ms.features.length : PILL_PREVIEW_LIMIT;
      const shown = ms.features.slice(0, initialLimit);
      const rest = ms.features.slice(initialLimit);

      const appendFeature = (feat) => {
        const li = domEl("li");
        const featHref = safeHref(
          `https://chromestatus.com/features?q=${encodeURIComponent(feat.slug)}`,
        );
        if (featHref) {
          const link = domEl("a", {
            target: "_blank",
            rel: "noopener noreferrer",
            title: feat.slug,
            text: feat.label,
          });
          link.href = featHref;
          li.append(link);
        } else {
          li.textContent = feat.label;
        }
        ul.append(li);
      };

      for (const feat of shown) appendFeature(feat);
      card.append(ul);

      if (rest.length) {
        const moreBtn = domEl("button", {
          type: "button",
          class: "mg-more-btn",
          text: `+${rest.length} more features in Chrome ${ms.m}`,
        });
        moreBtn.addEventListener("click", () => {
          for (const feat of rest) appendFeature(feat);
          moreBtn.remove();
        });
        card.append(moreBtn);
      }

      releaseList.append(card);
    }
  }

  // Control event listeners
  const setScope = (scope) => {
    state.scope = scope;
    btnFlagships.setAttribute("aria-pressed", scope === "flagships" ? "true" : "false");
    btnAll.setAttribute("aria-pressed", scope === "all" ? "true" : "false");
    renderTimeline();
  };
  btnFlagships.addEventListener("click", () => setScope("flagships"));
  btnAll.addEventListener("click", () => setScope("all"));

  vendorSelect.addEventListener("change", () => {
    state.vendor = vendorSelect.value;
    const list = visibleModels();
    if (list.length && !list.some((m) => m.model === state.selectedModel)) {
      state.selectedModel = list[0].model;
      renderInspector();
    }
    renderTimeline();
  });

  sortSelect.addEventListener("change", () => {
    state.sort = sortSelect.value;
    renderTimeline();
  });

  modelSelect.addEventListener("change", () => {
    state.selectedModel = modelSelect.value;
    const list = visibleModels();
    if (!list.some((m) => m.model === state.selectedModel) && state.scope === "flagships") {
      state.scope = "all";
      state.vendor = "all";
      vendorSelect.value = "all";
      btnFlagships.setAttribute("aria-pressed", "false");
      btnAll.setAttribute("aria-pressed", "true");
    }
    renderTimeline();
    renderInspector();
  });

  searchInput.addEventListener("input", () => {
    state.query = searchInput.value;
    renderInspector();
  });

  renderTimeline();
  renderInspector();

  if ("ResizeObserver" in window) {
    let lastW = timelineWrap.clientWidth;
    new ResizeObserver(() => {
      if (timelineWrap.clientWidth && timelineWrap.clientWidth !== lastW) {
        lastW = timelineWrap.clientWidth;
        renderTimeline();
      }
    }).observe(timelineWrap);
  }
}
