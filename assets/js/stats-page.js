// Charts for /stats/. Each <figure data-stat-chart> carries a compact JSON
// payload written by tools/stats/build.py:
//   { value_format, granularity, periods: [{s, e, partial}], series: [{label, slot, values: []}] }
// Time-series figures render as an inline SVG line chart with toggleable
// legend entries, hover crosshair/tooltip, and an optional log-scale switch.
// Multi-series snapshot figures (<= 3 points) render as horizontal comparison
// bars with deltas so sparse readings are legible without tangled short lines.
// Colours and dash patterns come from --viz-N / --viz-dash-N on .stats-page.

import * as geometry from "./stats-chart-geometry.js";
import { setupModelGap } from "./stats-model-gap.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// A percentage too small for two decimals, kept to two significant digits
// (the same rule as small_percent in tools/stats/build.py).
function smallPercent(v) {
  return v.toFixed(1 - Math.floor(Math.log10(Math.abs(v)))) + "%";
}
const isSmallPercent = (v) => v !== 0 && Math.abs(v) < 0.01;

function compact(v, format) {
  if (v == null || Number.isNaN(v)) return "–";
  if (format === "percent" && isSmallPercent(v)) return smallPercent(v);
  if (format === "percent") return (Math.abs(v) >= 1 ? v.toFixed(1) : v.toFixed(2)) + "%";
  if (format === "score") return Math.round(v).toLocaleString("en-GB");
  const prefix = format === "usd" ? "$" : "";
  const a = Math.abs(v);
  const f = (n, d) => prefix + (v < 0 ? "-" : "") + n.toFixed(d).replace(/\.0$/, "");
  if (a >= 1e12) return f(a / 1e12, 1) + "T";
  if (a >= 1e9) return f(a / 1e9, 1) + "B";
  if (a >= 1e7) return f(a / 1e6, 0) + "M";
  if (a >= 1e6) return f(a / 1e6, 1) + "M";
  if (a >= 1e4) return f(a / 1e3, 0) + "K";
  if (a >= 1e3) return f(a / 1e3, 1) + "K";
  return prefix + (Number.isInteger(v) ? v.toLocaleString() : v.toLocaleString(undefined, { maximumFractionDigits: 2 }));
}

function full(v, format) {
  if (v == null) return "–";
  if (format === "percent" && isSmallPercent(v)) return smallPercent(v);
  if (format === "percent") return v.toFixed(3).replace(/\.?0+$/, "") + "%";
  if (format === "usd") return "$" + Math.round(v).toLocaleString();
  return Number.isInteger(v) ? v.toLocaleString() : v.toLocaleString(undefined, { maximumFractionDigits: 3 });
}

function formatDelta(cur, prev, format) {
  if (cur == null || prev == null) return null;
  const diff = cur - prev;
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  if (format === "percent") {
    return `${sign}${Math.abs(diff).toFixed(1)} pts`;
  }
  const absText = compact(Math.abs(diff), format);
  if (prev === 0) return `${sign}${absText}`;
  const pct = Math.round(((cur - prev) / prev) * 100);
  const pctSign = pct > 0 ? "+" : pct < 0 ? "−" : "";
  return `${sign}${absText} (${pctSign}${Math.abs(pct)}%)`;
}

function periodLabel(p, granularity) {
  const d = new Date(p.s + "T00:00:00Z");
  const day = d.getUTCDate(), mon = MONTHS[d.getUTCMonth()], yr = d.getUTCFullYear();
  if (granularity === "monthly") return `${mon} ${yr}`;
  if (granularity === "weekly") return `w/c ${day} ${mon} ${yr}`;
  return `${day} ${mon} ${yr}`;
}

function niceTicks(min, max, count) {
  const span = max - min || 1;
  const rough = span / count;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const steps = [1, 2, 2.5, 5, 10];
  const step = steps.map((s) => s * pow).find((s) => span / s <= count) || 10 * pow;
  const ticks = [];
  for (let t = Math.ceil(min / step) * step; t <= max + step * 1e-6; t += step) ticks.push(+t.toFixed(10));
  return ticks;
}

function logTicks(min, max) {
  const ticks = [];
  for (let e = Math.floor(Math.log10(min)); e <= Math.ceil(Math.log10(max)); e++) {
    const base = 10 ** e;
    if (base >= min && base <= max) ticks.push(base);
  }
  if (ticks.length < 3) {
    for (let e = Math.floor(Math.log10(min)); e <= Math.ceil(Math.log10(max)); e++) {
      for (const m of [2, 5]) { const t = m * 10 ** e; if (t >= min && t <= max) ticks.push(t); }
    }
    ticks.sort((a, b) => a - b);
  }
  return ticks;
}

const svgNS = "http://www.w3.org/2000/svg";

// aifocus-0zk6: colour is one channel; the dash pattern is the second, so a
// reader who cannot separate the hues can still say which line is which
// (WCAG 1.4.1). Both come from the same per-slot custom properties, so the
// legend swatch and the plotted line cannot disagree.
function dashStyle(slot) {
  return `stroke-dasharray: var(--viz-dash-${slot})`;
}

// A legend/tooltip swatch drawn as a miniature of the series' own stroke.
function swatchFor(slot) {
  const svg = el("svg", { class: "swatch", viewBox: "0 0 18 8", width: "18", height: "8", "aria-hidden": "true", focusable: "false" });
  svg.append(el("line", {
    x1: 0, y1: 4, x2: 18, y2: 4,
    stroke: `var(--viz-${slot})`,
    "stroke-width": 2,
    "stroke-linecap": "round",
    style: dashStyle(slot),
  }));
  return svg;
}

function el(name, attrs = {}, text) {
  const n = document.createElementNS(svgNS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
}

function renderSnapshotBars(figure, host, data) {
  host.querySelector(".no-js-note")?.remove();
  const lastIdx = data.periods.length - 1;
  const prevIdx = lastIdx > 0 ? lastIdx - 1 : -1;
  const latestP = data.periods[lastIdx];
  const prevP = prevIdx >= 0 ? data.periods[prevIdx] : null;
  const unit = figure.dataset.unit || "";

  const header = document.createElement("div");
  header.className = "snap-head";
  const periodInfo = document.createElement("span");
  periodInfo.textContent = prevP
    ? `Latest snapshot: ${periodLabel(latestP, data.granularity)} (compared with ${periodLabel(prevP, data.granularity)})`
    : `Snapshot: ${periodLabel(latestP, data.granularity)}`;
  const unitSpan = document.createElement("span");
  unitSpan.className = "snap-unit";
  unitSpan.textContent = unit;
  header.append(periodInfo, unitSpan);

  const items = data.series.map((s, i) => ({
    label: s.label,
    slot: s.slot || i + 1,
    cur: s.values[lastIdx],
    prev: prevIdx >= 0 ? s.values[prevIdx] : null,
  }));

  const maxV = Math.max(...items.map((x) => x.cur ?? 0), 0);
  const list = document.createElement("div");
  list.className = "snap-bars";

  for (const item of items) {
    const row = document.createElement("div");
    row.className = "snap-row";

    const name = document.createElement("div");
    name.className = "snap-label";
    name.append(swatchFor(item.slot), document.createTextNode(item.label));

    const track = document.createElement("div");
    track.className = "snap-track";
    const fill = document.createElement("div");
    fill.className = "snap-fill";
    const pct = maxV > 0 && item.cur != null ? Math.max(item.cur > 0 ? 1.5 : 0, (item.cur / maxV) * 100) : 0;
    fill.style.width = `${pct.toFixed(1)}%`;
    fill.style.background = `var(--viz-${item.slot})`;
    track.append(fill);

    const nums = document.createElement("div");
    nums.className = "snap-nums";
    const valSpan = document.createElement("strong");
    valSpan.textContent = compact(item.cur, data.value_format);
    valSpan.title = full(item.cur, data.value_format);
    nums.append(valSpan);

    const delta = formatDelta(item.cur, item.prev, data.value_format);
    if (delta) {
      const deltaSpan = document.createElement("span");
      deltaSpan.className = "snap-delta";
      deltaSpan.textContent = delta;
      nums.append(deltaSpan);
    }

    row.append(name, track, nums);
    list.append(row);
  }

  host.append(header, list);
  const cap = figure.querySelector("figcaption");
  if (cap) cap.hidden = true;
}

function setupChart(figure) {
  const host = figure.querySelector(".chart-host");
  const data = JSON.parse(figure.querySelector("script[type='application/json']").textContent);
  if (!data.periods?.length || !data.series?.length) return;

  if (data.granularity === "snapshot" && data.periods.length <= 3) {
    renderSnapshotBars(figure, host, data);
    return;
  }

  const title = figure.dataset.title || "";
  const unit = figure.dataset.unit || "";
  const hidden = new Set();
  // Log scale is offered when there is something positive to plot; zero and
  // negative values simply break the line on the log scale.
  const maxV = Math.max(...data.series.flatMap((s) => s.values.filter((v) => v != null)));
  const minPos = Math.min(...data.series.flatMap((s) => s.values.filter((v) => v != null && v > 0)));
  const positive = Number.isFinite(minPos) && maxV > 0;
  const spansOrders = positive && maxV / minPos > 50 && data.series.length > 1;
  let useLog = spansOrders;

  const controls = document.createElement("div");
  controls.className = "chart-controls";
  const unitBadge = document.createElement("span");
  unitBadge.className = "chart-unit";
  unitBadge.textContent = unit;
  controls.append(unitBadge);

  const controlActions = document.createElement("div");
  controlActions.className = "chart-actions";

  let resetBtn = null;
  const legendButtons = [];
  if (data.series.length > 1) {
    resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "chart-reset";
    resetBtn.textContent = "Show all lines";
    resetBtn.hidden = true;
    resetBtn.addEventListener("click", () => {
      hidden.clear();
      for (const btn of legendButtons) btn.setAttribute("aria-pressed", "true");
      resetBtn.hidden = true;
      render();
    });
    controlActions.append(resetBtn);
  }

  if (positive && data.series.length > 1) {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox"; box.checked = useLog; box.className = "chart-log";
    box.addEventListener("change", () => { useLog = box.checked; render(); });
    label.append(box, " log scale");
    controlActions.append(label);
  }
  controls.append(controlActions);
  figure.insertBefore(controls, host);

  const legend = document.createElement("ul");
  legend.className = "chart-legend";
  if (data.series.length > 1) {
    data.series.forEach((s, i) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button"; btn.setAttribute("aria-pressed", "true");
      btn.append(swatchFor(s.slot || i + 1), s.label);
      btn.addEventListener("click", () => {
        if (hidden.has(i)) hidden.delete(i); else hidden.add(i);
        btn.setAttribute("aria-pressed", hidden.has(i) ? "false" : "true");
        if (resetBtn) resetBtn.hidden = hidden.size === 0;
        render();
      });
      legendButtons.push(btn);
      li.append(btn); legend.append(li);
    });
    figure.insertBefore(legend, figure.querySelector("figcaption"));
  }

  const tip = document.createElement("div");
  tip.className = "chart-tip"; tip.hidden = true;
  host.append(tip);

  function render() {
    // Measure before mutating: removing the SVG first would invalidate layout
    // and turn this clientWidth read into a forced synchronous reflow.
    const cssWidth = host.clientWidth;
    if (!cssWidth) return;
    const width = Math.max(280, cssWidth);
    // Below a 280px host the CSS box is smaller than this viewBox (page.html
    // sets svg { width: 100% }), so the browser scales the drawing and CSS px
    // are width/cssWidth user units. Pointer coordinates arrive in CSS px,
    // x(i), m and W are user units, and tooltip geometry is written in CSS
    // px; convert once per render instead of assuming the mapping is 1:1
    // (aifocus-lb2d: under ~312px viewports the cursor column sat 1-3 periods
    // left of the pointer).
    const cssScale = geometry.cssScale(width, cssWidth);
    host.querySelector("svg")?.remove();
    host.querySelector(".no-js-note")?.remove();
    const height = Math.round(Math.min(340, Math.max(220, width * 0.42)));
    const svg = el("svg", { viewBox: `0 0 ${width} ${height}`, width, height, role: "img", "aria-label": `Line chart: ${title}` });

    const shown = data.series.map((s, i) => ({ ...s, i })).filter((s) => !hidden.has(s.i));
    const vals = shown.flatMap((s) => s.values.filter((v) => v != null));
    if (!vals.length) { host.prepend(svg); return; }
    const pos = vals.filter((v) => v > 0);
    if (useLog && !pos.length) useLog = false;
    // Zero means nothing on a rating scale, so a "score" axis starts at the data.
    const isScore = data.value_format === "score";
    let lo = useLog ? Math.min(...pos) : isScore ? Math.min(...vals) : 0;
    let hi = Math.max(...vals);
    if (hi === lo) hi = lo + 1;
    const ticks = useLog ? logTicks(lo, hi) : niceTicks(lo, hi, 4);
    // Room for the longest axis label: small percentages need more than 54px.
    const longest = Math.max(0, ...ticks.map((t) => compact(t, data.value_format).length));
    const m = { top: 12, right: 16, bottom: 28, left: Math.max(54, longest * 7 + 8) };
    const W = width - m.left - m.right, H = height - m.top - m.bottom;
    if (!useLog && ticks.length) hi = Math.max(hi, ticks[ticks.length - 1]);
    if (useLog) { lo = Math.min(lo, ticks[0] ?? lo); hi = Math.max(hi, ticks[ticks.length - 1] ?? hi); }
    const n = data.periods.length;
    const t0 = Date.parse(data.periods[0].s), t1 = Date.parse(data.periods[n - 1].s);
    const x = (i) => m.left + (n === 1 ? W / 2 : ((Date.parse(data.periods[i].s) - t0) / (t1 - t0 || 1)) * W);
    const xs = data.periods.map((_, i) => x(i));
    const y = (v) => m.top + H - (useLog ? (Math.log10(v) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo) || 1) : (v - lo) / (hi - lo)) * H;

    for (const t of ticks) {
      svg.append(el("line", { class: "grid", x1: m.left, x2: m.left + W, y1: y(t), y2: y(t) }));
      svg.append(el("text", { x: m.left - 8, y: y(t) + 4, "text-anchor": "end" }, compact(t, data.value_format)));
    }
    svg.append(el("line", { class: "axis", x1: m.left, x2: m.left + W, y1: m.top + H, y2: m.top + H }));
    // x labels: first of each month, thinned to fit
    const monthStarts = [];
    let lastKey = "";
    data.periods.forEach((p, i) => {
      const key = p.s.slice(0, 7);
      if (key !== lastKey) { monthStarts.push(i); lastKey = key; }
    });
    const every = Math.max(1, Math.ceil(monthStarts.length / Math.max(2, Math.floor(W / 72))));
    monthStarts.forEach((i, k) => {
      if (k % every) return;
      const d = new Date(data.periods[i].s + "T00:00:00Z");
      svg.append(el("text", { x: x(i), y: m.top + H + 18, "text-anchor": "middle" }, `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`));
    });

    for (const s of shown) {
      const color = `var(--viz-${s.slot || s.i + 1})`;
      let d = "", pen = false;
      s.values.forEach((v, i) => {
        if (v == null || (useLog && v <= 0)) { pen = false; return; }
        d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true;
      });
      svg.append(el("path", { class: "line", d, stroke: color, style: dashStyle(s.slot || s.i + 1) }));
      s.values.forEach((v, i) => {
        if (v == null || (useLog && v <= 0)) return;
        const last = i === s.values.length - 1;
        if (data.periods[i].partial || last || n <= 12) {
          svg.append(el("circle", { class: "pt", cx: x(i), cy: y(v), r: data.periods[i].partial ? 4 : 3, stroke: color, fill: data.periods[i].partial ? "var(--background)" : color }));
        }
      });
    }

    const cursor = el("line", { class: "cursor", y1: m.top, y2: m.top + H, x1: 0, x2: 0, visibility: "hidden" });
    svg.append(cursor);
    const hit = el("rect", { x: m.left, y: m.top, width: W, height: H, fill: "transparent" });
    let lastBest = -1, tipW = 0, tipH = 0;
    hit.addEventListener("pointermove", (ev) => {
      // offsetX/Y are the pointer position relative to the nearest SVG
      // viewport's CSS box, computed by the browser when THIS event was
      // hit-tested. They force no layout, and they cannot go stale between
      // moves: a rect cached across moves drifts by the full reflow distance
      // when content above the chart moves it without a window scroll - a
      // font swap or an inserted heading is enough (aifocus-zrdn; aifocus-
      // bcfn first cached the rect and invalidated it on scroll, which misses
      // every other kind of reflow). They are CSS px; cssScale is user units
      // per CSS px, so scale them up into the units x(i) lives in - at or
      // above the 280px floor cssScale is 1.
      const best = geometry.nearestPeriod(ev.offsetX, xs, cssScale);
      cursor.setAttribute("x1", x(best)); cursor.setAttribute("x2", x(best)); cursor.setAttribute("visibility", "visible");
      if (best !== lastBest) {
        lastBest = best;
        const p = data.periods[best];
        tip.innerHTML = "";
        const b = document.createElement("b"); b.textContent = periodLabel(p, data.granularity) + (p.partial ? " (incomplete)" : "");
        tip.append(b);
        for (const s of shown) {
          const v = s.values[best];
          if (v == null) continue;
          const row = document.createElement("div"); row.className = "row";
          const name = document.createElement("span");
          name.append(swatchFor(s.slot || s.i + 1), s.label);
          const val = document.createElement("span"); val.textContent = full(v, data.value_format);
          row.append(name, val); tip.append(row);
        }
        tip.hidden = false;
        // Measure once per content change; the values are stale-safe for pure
        // repositioning, so within-column pointermoves do no layout work.
        tipW = tip.offsetWidth;
        tipH = tip.offsetHeight;
      }
      // Tooltip geometry comes back in CSS px against the svg's CSS box.
      // Both calls are pinned verbatim by tests/stats-chart-geometry.test.mjs
      // (aifocus-kv2v): the two historical defects were caller-side
      // inversions in this file, so the delegation itself is what the gate
      // protects - no unit arithmetic may reappear here.
      const { left, top } = geometry.placeTooltip(ev.offsetX, ev.offsetY, tipW, tipH, xs, best, cssScale, cssWidth, height);
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    });
    hit.addEventListener("pointerleave", () => { tip.hidden = true; cursor.setAttribute("visibility", "hidden"); lastBest = -1; });
    svg.append(hit);
    host.prepend(svg);
  }

  render();
  if ("ResizeObserver" in window) {
    let last = host.clientWidth;
    new ResizeObserver(() => {
      if (host.clientWidth && host.clientWidth !== last) {
        last = host.clientWidth;
        render();
      }
    }).observe(host);
  }
  const parentDetails = figure.closest("details");
  if (parentDetails) {
    parentDetails.addEventListener("toggle", () => {
      if (parentDetails.open) render();
    });
  }
}

for (const figure of document.querySelectorAll("[data-stat-chart]")) {
  try { setupChart(figure); } catch (err) { console.error("stats chart failed", err); }
}

for (const el of document.querySelectorAll("[data-model-gap]")) {
  try { setupModelGap(el); } catch (err) { console.error("model gap explorer failed", err); }
}

// Open any enclosing <details> when a hash link targets an element inside it.
function openHashDetails() {
  if (!location.hash || location.hash.length < 2) return;
  const target = document.getElementById(location.hash.slice(1));
  if (!target) return;
  let ancestor = target.closest("details");
  while (ancestor) {
    ancestor.open = true;
    ancestor = ancestor.parentElement ? ancestor.parentElement.closest("details") : null;
  }
  target.scrollIntoView({ block: "start" });
}
openHashDetails();
window.addEventListener("hashchange", openHashDetails);

// Section permalinks: the # after each heading is a normal link to the
// section's id, so it works without JavaScript. With it, a click also copies
// the absolute URL, so one chart can be shared without editing the address bar.
for (const link of document.querySelectorAll(".stat-link")) {
  link.addEventListener("click", async () => {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") return;
    try {
      await navigator.clipboard.writeText(new URL(link.getAttribute("href"), location.href).href);
    } catch {
      return; // clipboard denied: the hash navigation still happened
    }
    let note = link.nextElementSibling;
    if (!note || !note.classList.contains("stat-copied")) {
      note = document.createElement("span");
      note.className = "stat-copied";
      note.setAttribute("role", "status");
      link.after(note);
    }
    note.textContent = "Link copied";
    clearTimeout(note._timer);
    note._timer = setTimeout(() => { note.textContent = ""; }, 1800);
  });
}
