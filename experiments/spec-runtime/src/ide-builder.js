import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { parseWebIdlContract } from "./idl-studio.js";
import {
  createModelInstance,
  resolveProvider,
  streamModelText,
  stripCodeFences,
} from "./llm-bridge.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_IDE_DEMOS_DIR = path.join(ROOT, ".cache", "ide-demos");

export const IDE_DEMO_API_STYLES = Object.freeze(["proxy", "spec"]);
export const IDE_DEMO_MAX_FIELD_BYTES = 64 * 1024;
export const FORBIDDEN_DOM_SINK_RE = /\b(innerHTML|outerHTML|insertAdjacentHTML)\b/;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_TITLE_CHARS = 200;
const MAX_DESCRIPTION_BYTES = 2048;
const MAX_PROMPT_CHARS = 8192;

function deepFreeze(value) {
  if (!value || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function makeCodedError(Ctor, code, message, extra = null) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  if (extra && typeof extra === "object") {
    Object.assign(err, extra);
  }
  return err;
}

function assertValidDemoId(rawId) {
  if (typeof rawId !== "string") {
    throw makeCodedError(
      TypeError,
      "InvalidDemoId",
      "Demo id must be a string matching /^[a-z0-9][a-z0-9-]{0,63}$/",
    );
  }
  if (rawId.includes("..") || rawId.includes("/") || rawId.includes("\\")) {
    throw makeCodedError(
      Error,
      "PathEscapeError",
      `Demo id '${rawId}' contains disallowed path traversal characters`,
    );
  }
  const clean = rawId.trim();
  if (!SLUG_RE.test(clean) || clean !== rawId) {
    throw makeCodedError(
      TypeError,
      "InvalidDemoId",
      `Demo id '${rawId}' must match /^[a-z0-9][a-z0-9-]{0,63}$/`,
    );
  }
  return clean;
}

function assertBoundedString(value, fieldName, maxBytes = IDE_DEMO_MAX_FIELD_BYTES) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw makeCodedError(
      TypeError,
      "InvalidDemoInput",
      `Demo field '${fieldName}' must be a string`,
    );
  }
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes > maxBytes) {
    throw makeCodedError(
      RangeError,
      "FieldTooLarge",
      `Demo field '${fieldName}' (${bytes} bytes) exceeds ${maxBytes} byte limit`,
    );
  }
  return value;
}

function assertZeroForbiddenDomSinks(jsSource) {
  const match = FORBIDDEN_DOM_SINK_RE.exec(String(jsSource || ""));
  if (match) {
    throw makeCodedError(
      Error,
      "ForbiddenDomSink",
      `Generated or saved demo JS must not use '${match[1]}'; use document.createElement, textContent, and replaceChildren instead`,
      { sink: match[1] },
    );
  }
}

export function validateIdeDemoInput(demo) {
  if (!demo || typeof demo !== "object" || Array.isArray(demo)) {
    throw makeCodedError(TypeError, "InvalidDemoInput", "Demo input must be a plain object");
  }

  const id = assertValidDemoId(demo.id);

  if (typeof demo.title !== "string" || !demo.title.trim()) {
    throw makeCodedError(TypeError, "InvalidDemoInput", "Demo 'title' must be a non-empty string");
  }
  const title = demo.title.trim();
  if (title.length > MAX_TITLE_CHARS) {
    throw makeCodedError(
      RangeError,
      "FieldTooLarge",
      `Demo 'title' (${title.length} chars) exceeds ${MAX_TITLE_CHARS} character limit`,
    );
  }

  const description = assertBoundedString(
    demo.description ?? "",
    "description",
    MAX_DESCRIPTION_BYTES,
  ).trim();

  const rawApiStyle = demo.apiStyle === undefined ? "proxy" : demo.apiStyle;
  if (typeof rawApiStyle !== "string" || !IDE_DEMO_API_STYLES.includes(rawApiStyle)) {
    throw makeCodedError(
      TypeError,
      "InvalidApiStyle",
      `Demo 'apiStyle' must be one of [${IDE_DEMO_API_STYLES.join(", ")}] (got '${String(rawApiStyle)}')`,
    );
  }
  const apiStyle = rawApiStyle;

  const specHtml = assertBoundedString(demo.specHtml ?? "", "specHtml", IDE_DEMO_MAX_FIELD_BYTES);
  const html = assertBoundedString(demo.html ?? "", "html", IDE_DEMO_MAX_FIELD_BYTES);
  const css = assertBoundedString(demo.css ?? "", "css", IDE_DEMO_MAX_FIELD_BYTES);
  const js = assertBoundedString(demo.js ?? "", "js", IDE_DEMO_MAX_FIELD_BYTES);

  assertZeroForbiddenDomSinks(js);

  return {
    id,
    title,
    description,
    apiStyle,
    specHtml,
    html,
    css,
    js,
  };
}

const SHARED_APP_CSS_BASE = `:root {
  color-scheme: light dark;
  --bg: #0f172a;
  --panel: #1e293b;
  --panel-alt: #0b1220;
  --border: #334155;
  --text: #f8fafc;
  --muted: #94a3b8;
  --accent: #38bdf8;
  --ok: #34d399;
  --warn: #fbbf24;
  --err: #f87171;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 16px;
  background: var(--bg);
  color: var(--text);
  line-height: 1.45;
}
.app {
  max-width: 820px;
  margin: 0 auto;
  display: grid;
  gap: 14px;
}
.card {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px;
}
.header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
h1 { margin: 0; font-size: 1.15rem; letter-spacing: -0.01em; }
h2 { margin: 0 0 8px; font-size: 0.9rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
.subtitle { margin: 4px 0 0; font-size: 0.85rem; color: var(--muted); }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
input, select, textarea, button {
  font: inherit;
  border-radius: 8px;
  border: 1px solid var(--border);
  padding: 8px 10px;
  background: var(--panel-alt);
  color: var(--text);
}
button {
  cursor: pointer;
  background: #1d4ed8;
  border-color: #2563eb;
  font-weight: 600;
}
button.secondary {
  background: var(--panel-alt);
  border-color: var(--border);
  font-weight: 500;
}
button:disabled { opacity: 0.55; cursor: not-allowed; }
.badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 0.78rem;
  border: 1px solid var(--border);
  background: var(--panel-alt);
  color: var(--muted);
}
.badge.ok { color: var(--ok); border-color: rgba(52, 211, 153, 0.4); }
.badge.warn { color: var(--warn); border-color: rgba(251, 191, 36, 0.4); }
.badge.err { color: var(--err); border-color: rgba(248, 113, 113, 0.4); }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.status-line { font-size: 0.85rem; color: var(--muted); margin: 0; }`;

export const IDE_DEMO_STARTERS = deepFreeze([
  {
    id: "dns-inspector",
    title: "DNS Record Inspector",
    description:
      "Queries A, AAAA, TXT, and MX DNS records via window.network.dns.lookup and inspects coarse OS network path telemetry via window.api.continuity.readNetworkPath.",
    apiStyle: "proxy",
    starter: true,
    tags: ["dns", "network", "host-transport", "continuity"],
    specHtml: "",
    html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>DNS Record Inspector</h1>
        <p class="subtitle">Auto-proxy host DNS lookup paired with coarse OS network path state.</p>
      </div>
      <div class="row">
        <span class="badge" id="net-status">Path: pending</span>
        <span class="badge" id="net-iface">Interface: --</span>
        <span class="badge" id="net-flags">DNS: --</span>
      </div>
    </div>
  </section>

  <section class="card">
    <form id="dns-form" class="row">
      <label for="hostname-input">Hostname</label>
      <input id="hostname-input" name="hostname" value="paul.kinlan.me" placeholder="paul.kinlan.me" required />
      <label for="record-type-select">Type</label>
      <select id="record-type-select" name="recordType">
        <option value="A" selected>A</option>
        <option value="AAAA">AAAA</option>
        <option value="TXT">TXT</option>
        <option value="MX">MX</option>
      </select>
      <button type="submit" id="lookup-btn">Resolve DNS</button>
      <button type="button" class="secondary" id="refresh-path-btn">Refresh Network Path</button>
    </form>
    <p class="status-line" id="dns-status">Ready to query paul.kinlan.me.</p>
  </section>

  <section class="card">
    <h2>Resolved Records</h2>
    <div class="table-wrap">
      <table id="dns-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Type</th>
            <th>Record Value</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody id="dns-tbody"></tbody>
      </table>
    </div>
  </section>
</main>`,
    css: `${SHARED_APP_CSS_BASE}
#dns-form { margin-bottom: 10px; }
#hostname-input { flex: 1 1 220px; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
th, td {
  text-align: left;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
}
th { color: var(--muted); font-weight: 600; }
tbody tr:last-child td { border-bottom: none; }`,
    js: `const form = document.getElementById("dns-form");
const hostnameInput = document.getElementById("hostname-input");
const recordTypeSelect = document.getElementById("record-type-select");
const statusEl = document.getElementById("dns-status");
const tbody = document.getElementById("dns-tbody");
const netStatusBadge = document.getElementById("net-status");
const netIfaceBadge = document.getElementById("net-iface");
const netFlagsBadge = document.getElementById("net-flags");
const refreshPathBtn = document.getElementById("refresh-path-btn");

function makeCell(text, className = "") {
  const td = document.createElement("td");
  if (className) td.className = className;
  td.textContent = String(text);
  return td;
}

function renderRecords(records, recordType, sourceLabel) {
  const list = Array.isArray(records) ? records : [];
  if (list.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4;
    td.textContent = "No records returned for this query.";
    tr.appendChild(td);
    tbody.replaceChildren(tr);
    return;
  }

  const rows = list.map((rec, idx) => {
    const tr = document.createElement("tr");
    let display = "";
    if (rec && typeof rec === "object") {
      if ("exchange" in rec) {
        display = \`\${rec.exchange} (priority \${rec.priority ?? 0})\`;
      } else {
        display = JSON.stringify(rec);
      }
    } else {
      display = String(rec);
    }
    tr.appendChild(makeCell(idx + 1, "mono"));
    tr.appendChild(makeCell(recordType, "mono"));
    tr.appendChild(makeCell(display, "mono"));
    tr.appendChild(makeCell(sourceLabel));
    return tr;
  });
  tbody.replaceChildren(...rows);
}

async function refreshNetworkPath() {
  netStatusBadge.textContent = "Path: reading...";
  try {
    const pathInfo = await window.api.continuity.readNetworkPath();
    const status = pathInfo?.status || "unknown";
    const iface = pathInfo?.interfaceClass || "other";
    const supportsDns = pathInfo?.supportsDns !== false;
    netStatusBadge.textContent = \`Path: \${status}\`;
    netStatusBadge.className = \`badge \${status === "satisfied" ? "ok" : "warn"}\`;
    netIfaceBadge.textContent = \`Interface: \${iface}\`;
    const flags = [
      supportsDns ? "DNS ok" : "No DNS",
      pathInfo?.isExpensive ? "expensive" : "unmetered",
      pathInfo?.isConstrained ? "constrained" : "normal",
    ];
    netFlagsBadge.textContent = flags.join(" / ");
  } catch (err) {
    netStatusBadge.textContent = "Path: unavailable";
    netStatusBadge.className = "badge err";
    netFlagsBadge.textContent = String(err?.message || err);
  }
}

async function runLookup(hostname, recordType) {
  const host = String(hostname || "paul.kinlan.me").trim();
  const type = String(recordType || "A").toUpperCase();
  statusEl.textContent = \`Resolving \${type} records for \${host}...\`;
  try {
    const result =
      host === "paul.kinlan.me" && type === "A"
        ? await window.network.dns.lookup("paul.kinlan.me")
        : await window.network.dns.lookup(host, { recordType: type });
    const records = Array.isArray(result) ? result : result?.records || [];
    const source = result?.source || "auto-proxy";
    renderRecords(records, result?.recordType || type, source);
    if (result?.error) {
      statusEl.textContent = \`Resolved with fallback warning for \${host}: \${result.error}\`;
    } else {
      statusEl.textContent = \`Found \${records.length} \${type} record(s) for \${host} via \${source}.\`;
    }
  } catch (err) {
    renderRecords([], type, "error");
    statusEl.textContent = \`Lookup failed: \${err?.message || String(err)}\`;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  runLookup(hostnameInput.value, recordTypeSelect.value);
});

refreshPathBtn.addEventListener("click", () => {
  refreshNetworkPath();
});

refreshNetworkPath();
runLookup("paul.kinlan.me", "A");`,
  },

  {
    id: "haptic-bpm-pad",
    title: "Haptic BPM Rhythm Pad",
    description:
      "Interactive tactile rhythm pad calling window.api.haptics.pulse alongside tap-tempo BPM calculation, window.api.heartRate telemetry, and window.api.thermal readout.",
    apiStyle: "proxy",
    starter: true,
    tags: ["haptics", "bpm", "heart-rate", "thermal"],
    specHtml: "",
    html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>Haptic BPM Rhythm Pad</h1>
        <p class="subtitle">Tap pads for trackpad haptic pulses, rolling tap-tempo BPM, heart-rate readout, and thermal state.</p>
      </div>
      <div class="row">
        <span class="badge ok" id="bpm-badge">BPM: --</span>
        <span class="badge" id="hr-badge">HR: --</span>
        <span class="badge" id="thermal-badge">Thermal: --</span>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>Rhythm Pads</h2>
    <div class="pad-grid" id="pad-grid">
      <button type="button" class="pad" data-pattern="alignment" data-label="Alignment">Pad 1: Alignment</button>
      <button type="button" class="pad" data-pattern="generic" data-label="Generic">Pad 2: Generic</button>
      <button type="button" class="pad" data-pattern="levelChange" data-label="Level Change">Pad 3: Level Change</button>
      <button type="button" class="pad" data-pattern="alignment" data-label="Accent">Pad 4: Accent</button>
    </div>
    <div class="row" style="margin-top: 12px;">
      <button type="button" class="secondary" id="sync-hr-btn">Read Heart Rate</button>
      <button type="button" class="secondary" id="read-thermal-btn">Read Thermal</button>
      <button type="button" class="secondary" id="reset-bpm-btn">Reset Tempo</button>
    </div>
    <p class="status-line" id="pad-status" style="margin-top: 10px;">Tap any pad to pulse window.api.haptics.</p>
  </section>

  <section class="card">
    <h2>Beat History</h2>
    <div class="beat-strip" id="beat-strip"></div>
  </section>
</main>`,
    css: `${SHARED_APP_CSS_BASE}
.pad-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}
.pad {
  min-height: 76px;
  background: linear-gradient(135deg, #1d4ed8, #0f766e);
  border: 1px solid rgba(56, 189, 248, 0.4);
  font-size: 0.92rem;
  transition: transform 90ms ease;
}
.pad:active { transform: scale(0.97); }
.beat-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 36px;
  align-items: center;
}
.beat-chip {
  padding: 4px 8px;
  border-radius: 6px;
  background: var(--panel-alt);
  border: 1px solid var(--border);
  font-size: 0.78rem;
}`,
    js: `const padGrid = document.getElementById("pad-grid");
const bpmBadge = document.getElementById("bpm-badge");
const hrBadge = document.getElementById("hr-badge");
const thermalBadge = document.getElementById("thermal-badge");
const padStatus = document.getElementById("pad-status");
const beatStrip = document.getElementById("beat-strip");
const syncHrBtn = document.getElementById("sync-hr-btn");
const readThermalBtn = document.getElementById("read-thermal-btn");
const resetBpmBtn = document.getElementById("reset-bpm-btn");

const tapTimes = [];
const beatEvents = [];

function computeBpm() {
  if (tapTimes.length < 2) return null;
  const recent = tapTimes.slice(-8);
  let sum = 0;
  for (let i = 1; i < recent.length; i += 1) {
    sum += recent[i] - recent[i - 1];
  }
  const avgMs = sum / (recent.length - 1);
  if (avgMs <= 0) return null;
  return Math.round(60000 / avgMs);
}

function renderBeats() {
  if (beatEvents.length === 0) {
    const empty = document.createElement("span");
    empty.className = "status-line";
    empty.textContent = "No beats recorded yet.";
    beatStrip.replaceChildren(empty);
    return;
  }
  const chips = beatEvents.map((evt) => {
    const span = document.createElement("span");
    span.className = "beat-chip mono";
    span.textContent = \`\${evt.label} (\${evt.pattern})\`;
    return span;
  });
  beatStrip.replaceChildren(...chips);
}

async function triggerPad(pattern, label) {
  const now = Date.now();
  tapTimes.push(now);
  if (tapTimes.length > 16) tapTimes.shift();
  const bpm = computeBpm();
  bpmBadge.textContent = bpm ? \`BPM: \${bpm}\` : "BPM: tap again";

  beatEvents.push({ pattern, label, ts: now });
  if (beatEvents.length > 12) beatEvents.shift();
  renderBeats();

  try {
    const res =
      pattern === "alignment"
        ? await window.api.haptics.pulse("alignment")
        : await window.api.haptics.pulse(pattern);
    const mode = res?.simulated ? "simulated" : "hardware";
    padStatus.textContent = \`Triggered \${pattern} pulse (\${mode})\${bpm ? \` at \${bpm} BPM\` : ""}.\`;
  } catch (err) {
    padStatus.textContent = \`Haptic pulse error: \${err?.message || String(err)}\`;
  }
}

async function readHeartRate() {
  hrBadge.textContent = "HR: reading...";
  try {
    const reading = await window.api.heartRate.read();
    const val = reading?.bpm ?? reading?.devices?.[0]?.name ?? "ready";
    hrBadge.textContent = typeof val === "number" ? \`HR: \${val} bpm\` : \`HR: \${val}\`;
    hrBadge.className = "badge ok";
  } catch (err) {
    hrBadge.textContent = "HR: unavailable";
    hrBadge.className = "badge warn";
    padStatus.textContent = \`Heart-rate query failed: \${err?.message || String(err)}\`;
  }
}

async function readThermal() {
  thermalBadge.textContent = "Thermal: reading...";
  try {
    const snap = await window.api.thermal.readSnapshot();
    const state = snap?.thermalState || "nominal";
    const pct = snap?.batteryPercent != null ? \` (\${snap.batteryPercent}%)\` : "";
    thermalBadge.textContent = \`Thermal: \${state}\${pct}\`;
    thermalBadge.className = \`badge \${state === "nominal" ? "ok" : "warn"}\`;
  } catch (err) {
    thermalBadge.textContent = "Thermal: unavailable";
    thermalBadge.className = "badge err";
    padStatus.textContent = \`Thermal query failed: \${err?.message || String(err)}\`;
  }
}

padGrid.addEventListener("click", (event) => {
  const btn = event.target.closest("button[data-pattern]");
  if (!btn) return;
  triggerPad(btn.dataset.pattern, btn.dataset.label || btn.dataset.pattern);
});

syncHrBtn.addEventListener("click", () => readHeartRate());
readThermalBtn.addEventListener("click", () => readThermal());
resetBpmBtn.addEventListener("click", () => {
  tapTimes.length = 0;
  beatEvents.length = 0;
  bpmBadge.textContent = "BPM: --";
  padStatus.textContent = "Tap tempo cleared.";
  renderBeats();
});

renderBeats();
readThermal();`,
  },

  {
    id: "ambient-focus-timer",
    title: "Ambient Adaptive Focus Timer",
    description:
      "Adaptive Pomodoro focus timer reading window.api.ambientLight and window.api.presence, dimming the UI in low light and pausing cleanly on DND or lock.",
    apiStyle: "proxy",
    starter: true,
    tags: ["ambient-light", "presence", "focus", "timer"],
    specHtml: "",
    html: `<main class="app" id="focus-root" data-light-level="indoor">
  <section class="card">
    <div class="header">
      <div>
        <h1>Ambient Adaptive Focus Timer</h1>
        <p class="subtitle">Adjusts surface contrast to room illuminance and pauses cleanly on OS Do Not Disturb.</p>
      </div>
      <div class="row">
        <span class="badge" id="lux-badge">Light: --</span>
        <span class="badge" id="presence-badge">Presence: --</span>
      </div>
    </div>
  </section>

  <section class="card timer-card">
    <div class="row">
      <button type="button" class="secondary" id="mode-focus-btn">Focus (25:00)</button>
      <button type="button" class="secondary" id="mode-break-btn">Break (05:00)</button>
      <label class="row" style="margin-left: auto; font-size: 0.85rem;">
        <input type="checkbox" id="auto-pause-dnd" checked />
        Auto-pause & dim on DND
      </label>
    </div>
    <div class="clock mono" id="timer-clock">25:00</div>
    <progress id="timer-progress" max="1500" value="1500"></progress>
    <div class="row">
      <button type="button" id="start-btn">Start</button>
      <button type="button" class="secondary" id="pause-btn">Pause</button>
      <button type="button" class="secondary" id="reset-btn">Reset</button>
      <button type="button" class="secondary" id="poll-sensors-btn">Poll Ambient & Presence</button>
    </div>
    <p class="status-line" id="timer-status">Idle. Poll sensors or start a focus interval.</p>
  </section>

  <section class="card">
    <h2>Adaptation Log</h2>
    <ul class="log-list" id="focus-log"></ul>
  </section>
</main>`,
    css: `${SHARED_APP_CSS_BASE}
#focus-root[data-light-level="dark"] { --bg: #020617; --panel: #0f172a; --text: #cbd5e1; }
#focus-root[data-light-level="dim"] { --bg: #0b1120; --panel: #172033; --text: #e2e8f0; }
#focus-root[data-light-level="bright"] { --bg: #f1f5f9; --panel: #ffffff; --panel-alt: #f8fafc; --border: #cbd5e1; --text: #0f172a; --muted: #475569; }
#focus-root[data-light-level="sunlight"] { --bg: #ffffff; --panel: #f8fafc; --panel-alt: #ffffff; --border: #94a3b8; --text: #020617; --muted: #334155; }
#focus-root.is-dimmed .timer-card { opacity: 0.72; }
.timer-card { display: grid; gap: 12px; }
.clock { font-size: 3rem; font-weight: 700; letter-spacing: 0.04em; text-align: center; }
progress { width: 100%; height: 10px; }
.log-list { margin: 0; padding-left: 18px; display: grid; gap: 4px; font-size: 0.84rem; color: var(--muted); }`,
    js: `const root = document.getElementById("focus-root");
const luxBadge = document.getElementById("lux-badge");
const presenceBadge = document.getElementById("presence-badge");
const clockEl = document.getElementById("timer-clock");
const progressEl = document.getElementById("timer-progress");
const statusEl = document.getElementById("timer-status");
const logList = document.getElementById("focus-log");
const autoPauseDnd = document.getElementById("auto-pause-dnd");
const startBtn = document.getElementById("start-btn");
const pauseBtn = document.getElementById("pause-btn");
const resetBtn = document.getElementById("reset-btn");
const modeFocusBtn = document.getElementById("mode-focus-btn");
const modeBreakBtn = document.getElementById("mode-break-btn");
const pollBtn = document.getElementById("poll-sensors-btn");

let durationSec = 25 * 60;
let remainingSec = durationSec;
let timerId = null;
const entries = [];

function formatTime(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = String(Math.floor(s / 60)).padStart(2, "0");
  const secs = String(s % 60).padStart(2, "0");
  return \`\${mins}:\${secs}\`;
}

function addLog(message) {
  const stamp = new Date().toLocaleTimeString();
  entries.unshift(\`[\${stamp}] \${message}\`);
  if (entries.length > 10) entries.pop();
  const nodes = entries.map((line) => {
    const li = document.createElement("li");
    li.textContent = line;
    return li;
  });
  logList.replaceChildren(...nodes);
}

function renderClock() {
  clockEl.textContent = formatTime(remainingSec);
  progressEl.max = durationSec;
  progressEl.value = remainingSec;
}

function pauseTimer(reason = "Paused.") {
  if (timerId !== null) {
    clearInterval(timerId);
    timerId = null;
  }
  statusEl.textContent = reason;
}

function startTimer() {
  if (timerId !== null) return;
  if (remainingSec <= 0) remainingSec = durationSec;
  statusEl.textContent = "Timer running.";
  timerId = setInterval(() => {
    remainingSec -= 1;
    renderClock();
    if (remainingSec <= 0) {
      pauseTimer("Interval complete.");
      addLog("Focus interval reached 00:00.");
    }
  }, 1000);
}

function setMode(seconds, label) {
  pauseTimer(\`Switched to \${label} mode.\`);
  durationSec = seconds;
  remainingSec = seconds;
  renderClock();
  addLog(\`Mode set to \${label} (\${formatTime(seconds)}).\`);
}

async function pollSensors() {
  try {
    const light = await window.api.ambientLight.readQuantized();
    const level = String(light?.level || "indoor");
    const lux = light?.luxBucket ?? light?.illuminance ?? 180;
    root.dataset.lightLevel = level;
    luxBadge.textContent = \`Light: \${level} (\${lux} lux)\`;
    luxBadge.className = "badge ok";
    addLog(\`Ambient light bucket: \${level} (\${lux} lux).\`);
  } catch (err) {
    luxBadge.textContent = "Light: unavailable";
    luxBadge.className = "badge warn";
    addLog(\`Ambient light unavailable: \${err?.message || String(err)}\`);
  }

  try {
    const presence = await window.api.presence.readState();
    const state = String(presence?.state || "active");
    const dnd = state === "dnd" || Boolean(presence?.focusModeActive) || Boolean(presence?.screenLocked);
    presenceBadge.textContent = \`Presence: \${state}\${dnd ? " (DND)" : ""}\`;
    presenceBadge.className = \`badge \${dnd ? "warn" : "ok"}\`;
    root.classList.toggle("is-dimmed", dnd);
    if (dnd && autoPauseDnd.checked && timerId !== null) {
      pauseTimer("Paused cleanly: OS Focus/DND or lock active.");
      addLog("Auto-paused and dimmed timer due to OS DND/lock.");
    } else {
      addLog(\`Presence state: \${state} (idle bucket: \${presence?.idleBucket || "active"}).\`);
    }
  } catch (err) {
    presenceBadge.textContent = "Presence: unavailable";
    presenceBadge.className = "badge warn";
    addLog(\`Presence unavailable: \${err?.message || String(err)}\`);
  }
}

startBtn.addEventListener("click", () => startTimer());
pauseBtn.addEventListener("click", () => pauseTimer("Paused by user."));
resetBtn.addEventListener("click", () => {
  pauseTimer("Reset.");
  remainingSec = durationSec;
  renderClock();
});
modeFocusBtn.addEventListener("click", () => setMode(25 * 60, "Focus"));
modeBreakBtn.addEventListener("click", () => setMode(5 * 60, "Break"));
pollBtn.addEventListener("click", () => pollSensors());

renderClock();
pollSensors();`,
  },

  {
    id: "desktop-build-hud",
    title: "Desktop Build HUD",
    description:
      "Live build status HUD wiring window.api.desktopShell.setDockProgress, native toast notifications, global hotkey chip, and window.api.accelerator.readBudget.",
    apiStyle: "proxy",
    starter: true,
    tags: ["desktop-shell", "dock", "hotkey", "accelerator"],
    specHtml: "",
    html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>Desktop Build HUD</h1>
        <p class="subtitle">Synchronizes build progress to the OS dock, native notifications, hotkeys, and local accelerator budget.</p>
      </div>
      <div class="row">
        <span class="badge" id="accel-tier">Tier: --</span>
        <span class="badge" id="accel-backend">Backend: --</span>
        <span class="badge" id="accel-gb">Budget: --</span>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>Build Pipeline</h2>
    <div class="stage-row" id="stage-list"></div>
    <div class="row" style="margin-top: 12px;">
      <label for="progress-range">Dock Progress</label>
      <input type="range" id="progress-range" min="0" max="100" value="35" />
      <span class="mono" id="progress-label">35%</span>
    </div>
    <div class="row" style="margin-top: 10px;">
      <button type="button" id="advance-btn">Advance Stage</button>
      <button type="button" class="secondary" id="notify-btn">Send Build Toast</button>
      <button type="button" class="secondary" id="hotkey-btn">Register Hotkey (Alt+Shift+B)</button>
      <button type="button" class="secondary" id="clear-dock-btn">Clear Dock</button>
      <button type="button" class="secondary" id="budget-btn">Refresh Budget</button>
    </div>
    <p class="status-line" id="hud-status" style="margin-top: 10px;">Ready to sync build HUD with desktop shell.</p>
  </section>

  <section class="card">
    <h2>HUD Event Stream</h2>
    <ul class="log-list" id="hud-log"></ul>
  </section>
</main>`,
    css: `${SHARED_APP_CSS_BASE}
.stage-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
}
.stage-chip {
  padding: 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--panel-alt);
  font-size: 0.85rem;
}
.stage-chip.active { border-color: var(--accent); color: var(--accent); }
.stage-chip.done { border-color: var(--ok); color: var(--ok); }
#progress-range { flex: 1 1 200px; }
.log-list { margin: 0; padding-left: 18px; display: grid; gap: 4px; font-size: 0.84rem; color: var(--muted); }`,
    js: `const STAGES = [
  { id: "lint", label: "1. Lint", pct: 25 },
  { id: "bundle", label: "2. Bundle", pct: 50 },
  { id: "test", label: "3. Test", pct: 75 },
  { id: "release", label: "4. Release", pct: 100 },
];

const stageList = document.getElementById("stage-list");
const progressRange = document.getElementById("progress-range");
const progressLabel = document.getElementById("progress-label");
const advanceBtn = document.getElementById("advance-btn");
const notifyBtn = document.getElementById("notify-btn");
const hotkeyBtn = document.getElementById("hotkey-btn");
const clearDockBtn = document.getElementById("clear-dock-btn");
const budgetBtn = document.getElementById("budget-btn");
const hudStatus = document.getElementById("hud-status");
const hudLog = document.getElementById("hud-log");
const accelTier = document.getElementById("accel-tier");
const accelBackend = document.getElementById("accel-backend");
const accelGb = document.getElementById("accel-gb");

let stageIdx = 1;
let hotkeyRegistered = false;
const events = [];

function pushLog(msg) {
  events.unshift(\`[\${new Date().toLocaleTimeString()}] \${msg}\`);
  if (events.length > 10) events.pop();
  hudLog.replaceChildren(
    ...events.map((line) => {
      const li = document.createElement("li");
      li.textContent = line;
      return li;
    }),
  );
}

function renderStages(pct) {
  const nodes = STAGES.map((stage, i) => {
    const div = document.createElement("div");
    const done = pct >= stage.pct;
    const active = !done && i === stageIdx;
    div.className = \`stage-chip\${done ? " done" : active ? " active" : ""}\`;
    div.textContent = \`\${stage.label} — \${done ? "done" : active ? "running" : "queued"}\`;
    return div;
  });
  stageList.replaceChildren(...nodes);
}

async function syncDockProgress(pct, badge) {
  const ratio = pct === null ? null : Math.max(0, Math.min(1, pct / 100));
  progressLabel.textContent = pct === null ? "cleared" : \`\${pct}%\`;
  renderStages(pct ?? 0);
  try {
    await window.api.desktopShell.setDockProgress(ratio, badge);
    hudStatus.textContent =
      ratio === null ? "Cleared dock progress." : \`Dock progress synced to \${pct}% (badge: \${badge || "none"}).\`;
    pushLog(hudStatus.textContent);
  } catch (err) {
    hudStatus.textContent = \`Dock update failed: \${err?.message || String(err)}\`;
    pushLog(hudStatus.textContent);
  }
}

async function sendBuildToast(title, body, urgency = "normal") {
  try {
    await window.api.desktopShell.postNativeNotification({ title, body, urgency, silent: false });
    hudStatus.textContent = \`Posted native notification: \${title}\`;
    pushLog(hudStatus.textContent);
  } catch (err) {
    hudStatus.textContent = \`Notification failed: \${err?.message || String(err)}\`;
    pushLog(hudStatus.textContent);
  }
}

async function toggleHotkey() {
  try {
    if (!hotkeyRegistered) {
      await window.api.desktopShell.registerGlobalHotkey("Alt+Shift+B", "build-hud-trigger");
      hotkeyRegistered = true;
      hotkeyBtn.textContent = "Unregister Hotkey (Alt+Shift+B)";
      hudStatus.textContent = "Registered global hotkey Alt+Shift+B.";
    } else {
      await window.api.desktopShell.unregisterGlobalHotkey({ id: "build-hud-trigger" });
      hotkeyRegistered = false;
      hotkeyBtn.textContent = "Register Hotkey (Alt+Shift+B)";
      hudStatus.textContent = "Unregistered global hotkey Alt+Shift+B.";
    }
    pushLog(hudStatus.textContent);
  } catch (err) {
    hudStatus.textContent = \`Hotkey toggle failed: \${err?.message || String(err)}\`;
    pushLog(hudStatus.textContent);
  }
}

async function refreshBudget() {
  try {
    const budget = await window.api.accelerator.readBudget();
    accelTier.textContent = \`Tier: \${budget?.tier || "medium"}\`;
    accelTier.className = "badge ok";
    accelBackend.textContent = \`Backend: \${budget?.backend || "cpu-only"}\`;
    accelGb.textContent = \`Model cap: \${budget?.recommendedModelGb ?? 4} GB\${budget?.unifiedMemory ? " unified" : ""}\`;
    pushLog(\`Accelerator budget: \${budget?.tier} / \${budget?.backend}\`);
  } catch (err) {
    accelTier.textContent = "Tier: unavailable";
    accelTier.className = "badge warn";
    pushLog(\`Accelerator query failed: \${err?.message || String(err)}\`);
  }
}

progressRange.addEventListener("change", () => {
  const pct = Number(progressRange.value);
  stageIdx = Math.min(STAGES.length - 1, Math.floor(pct / 25));
  syncDockProgress(pct, pct === 100 ? "OK" : String(stageIdx + 1));
});

advanceBtn.addEventListener("click", async () => {
  stageIdx = (stageIdx + 1) % STAGES.length;
  const stage = STAGES[stageIdx];
  progressRange.value = String(stage.pct);
  await syncDockProgress(stage.pct, stage.pct === 100 ? "OK" : String(stageIdx + 1));
  if (stage.pct === 100) {
    await sendBuildToast("Build Complete", "All 4 pipeline stages passed.", "normal");
  }
});

notifyBtn.addEventListener("click", () => {
  sendBuildToast("Build HUD Status", \`Current pipeline progress: \${progressRange.value}%\`, "normal");
});

hotkeyBtn.addEventListener("click", () => toggleHotkey());
clearDockBtn.addEventListener("click", () => {
  progressRange.value = "0";
  stageIdx = 0;
  syncDockProgress(null, null);
});
budgetBtn.addEventListener("click", () => refreshBudget());

renderStages(Number(progressRange.value));
refreshBudget();`,
  },

  {
    id: "local-ai-scratchpad",
    title: "Local AI Text Scratchpad",
    description:
      "On-device text analyzer and jailed workspace note saver calling window.api.localVision.analyzeText and window.api.fileWorkspace.writeSampleFile.",
    apiStyle: "proxy",
    starter: true,
    tags: ["local-ai", "vision", "file-workspace", "scratchpad"],
    specHtml: "",
    html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>Local AI Text Scratchpad</h1>
        <p class="subtitle">Analyzes text on-device via window.api.localVision and persists notes inside a jailed window.api.fileWorkspace.</p>
      </div>
      <span class="badge mono" id="byte-counter">0 / 8192 B</span>
    </div>
  </section>

  <section class="card">
    <div class="row" style="margin-bottom: 10px;">
      <label for="file-name-input">Workspace File</label>
      <input id="file-name-input" value="scratchpad-note.md" />
      <button type="button" id="analyze-btn">Analyze Text</button>
      <button type="button" class="secondary" id="translate-btn">Translate Preview (ES)</button>
      <button type="button" class="secondary" id="save-file-btn">Save to Workspace</button>
    </div>
    <textarea id="scratchpad-input" rows="6">Spec runtime exposes host capabilities behind explicit consent and strict schema boundaries. Local text analysis and jailed file storage run without sending drafts off-device.</textarea>
    <p class="status-line" id="scratchpad-status" style="margin-top: 8px;">Ready for local analysis.</p>
  </section>

  <section class="card">
    <h2>Analysis Output</h2>
    <div class="metrics-grid" id="metrics-grid"></div>
    <p class="status-line mono" id="translation-output" style="margin-top: 10px;"></p>
  </section>

  <section class="card">
    <h2>Jailed Workspace Files</h2>
    <ul class="file-list" id="workspace-files"></ul>
  </section>
</main>`,
    css: `${SHARED_APP_CSS_BASE}
textarea { width: 100%; resize: vertical; }
.metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
}
.metric-box {
  background: var(--panel-alt);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px;
}
.metric-label { font-size: 0.75rem; color: var(--muted); text-transform: uppercase; }
.metric-value { font-size: 1rem; font-weight: 600; margin-top: 4px; }
.file-list { margin: 0; padding-left: 18px; display: grid; gap: 4px; font-size: 0.85rem; }`,
    js: `const encoder = new TextEncoder();
const inputEl = document.getElementById("scratchpad-input");
const filenameEl = document.getElementById("file-name-input");
const byteCounterEl = document.getElementById("byte-counter");
const statusEl = document.getElementById("scratchpad-status");
const metricsGrid = document.getElementById("metrics-grid");
const translationOutput = document.getElementById("translation-output");
const workspaceFilesEl = document.getElementById("workspace-files");
const analyzeBtn = document.getElementById("analyze-btn");
const translateBtn = document.getElementById("translate-btn");
const saveFileBtn = document.getElementById("save-file-btn");

function updateByteCounter() {
  const bytes = encoder.encode(inputEl.value).length;
  byteCounterEl.textContent = \`\${bytes} / 8192 B\`;
  byteCounterEl.className = \`badge mono \${bytes > 8192 ? "err" : "ok"}\`;
  return bytes;
}

function renderMetrics(pairs) {
  const cards = pairs.map(([label, value]) => {
    const box = document.createElement("div");
    box.className = "metric-box";
    const lbl = document.createElement("div");
    lbl.className = "metric-label";
    lbl.textContent = label;
    const val = document.createElement("div");
    val.className = "metric-value mono";
    val.textContent = String(value);
    box.appendChild(lbl);
    box.appendChild(val);
    return box;
  });
  metricsGrid.replaceChildren(...cards);
}

async function refreshWorkspaceFiles() {
  try {
    const listing = await window.api.fileWorkspace.listWorkspace();
    const files = Array.isArray(listing?.files) ? listing.files : [];
    if (files.length === 0) {
      const li = document.createElement("li");
      li.textContent = "Workspace is empty. Save a note to create a jailed file.";
      workspaceFilesEl.replaceChildren(li);
      return;
    }
    const items = files.map((file) => {
      const li = document.createElement("li");
      li.className = "mono";
      const tagSuffix = Array.isArray(file.tags) && file.tags.length ? \` [\${file.tags.join(", ")}]\` : "";
      li.textContent = \`\${file.path} (\${file.sizeBytes ?? 0} B)\${tagSuffix}\`;
      return li;
    });
    workspaceFilesEl.replaceChildren(...items);
  } catch (err) {
    const li = document.createElement("li");
    li.textContent = \`Workspace listing unavailable: \${err?.message || String(err)}\`;
    workspaceFilesEl.replaceChildren(li);
  }
}

async function runAnalyze() {
  const bytes = updateByteCounter();
  if (bytes > 8192) {
    statusEl.textContent = "Input exceeds 8192-byte localVision cap.";
    return;
  }
  statusEl.textContent = "Running local text analysis...";
  try {
    const res = await window.api.localVision.analyzeText(inputEl.value);
    const words = res?.wordCount ?? inputEl.value.trim().split(/\\s+/).filter(Boolean).length;
    const sentences = res?.sentenceCount ?? inputEl.value.split(/[.!?]+/).filter((s) => s.trim()).length;
    const lang = res?.language || res?.detectedLanguage || "en";
    const sentiment = res?.sentiment || res?.tone || "neutral";
    renderMetrics([
      ["Language", lang],
      ["Words", words],
      ["Sentences", sentences],
      ["Tone", sentiment],
      ["Bytes", res?.byteLength ?? bytes],
    ]);
    statusEl.textContent = "Local text analysis complete.";
  } catch (err) {
    statusEl.textContent = \`Analysis failed: \${err?.message || String(err)}\`;
  }
}

async function runTranslate() {
  const bytes = updateByteCounter();
  if (bytes > 8192) {
    statusEl.textContent = "Input exceeds 8192-byte cap for translation preview.";
    return;
  }
  statusEl.textContent = "Generating offline translation preview...";
  try {
    const res = await window.api.localVision.translatePreview({
      text: inputEl.value,
      sourceLocale: "en",
      targetLocale: "es",
    });
    translationOutput.textContent = \`ES Preview: \${res?.translatedText || res?.text || JSON.stringify(res)}\`;
    statusEl.textContent = "Offline translation preview ready.";
  } catch (err) {
    statusEl.textContent = \`Translation preview failed: \${err?.message || String(err)}\`;
  }
}

async function saveToWorkspace() {
  const name = filenameEl.value.trim() || "scratchpad-note.md";
  statusEl.textContent = \`Saving \${name} to jailed workspace...\`;
  try {
    const written = await window.api.fileWorkspace.writeSampleFile(name, inputEl.value);
    statusEl.textContent = \`Saved \${written?.path || name} (\${written?.sizeBytes ?? updateByteCounter()} B).\`;
    await refreshWorkspaceFiles();
  } catch (err) {
    statusEl.textContent = \`Workspace save failed: \${err?.message || String(err)}\`;
  }
}

inputEl.addEventListener("input", () => updateByteCounter());
analyzeBtn.addEventListener("click", () => runAnalyze());
translateBtn.addEventListener("click", () => runTranslate());
saveFileBtn.addEventListener("click", () => saveToWorkspace());

updateByteCounter();
runAnalyze();
refreshWorkspaceFiles();`,
  },
]);

function savedDemoPath(id, dir = DEFAULT_IDE_DEMOS_DIR) {
  const safeId = assertValidDemoId(id);
  const resolvedDir = path.resolve(dir);
  const filePath = path.resolve(resolvedDir, `${safeId}.json`);
  if (!filePath.startsWith(resolvedDir + path.sep)) {
    throw makeCodedError(
      Error,
      "PathEscapeError",
      `Resolved path escapes IDE demos directory for id '${safeId}'`,
    );
  }
  return filePath;
}

export function listIdeDemos(dir = DEFAULT_IDE_DEMOS_DIR) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, entry), "utf8"));
      if (parsed && typeof parsed === "object" && typeof parsed.id === "string") {
        out.push(parsed);
      }
    } catch {}
  }
  return out.sort(
    (a, b) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0),
  );
}

export function getIdeDemo(id, dir = DEFAULT_IDE_DEMOS_DIR) {
  const filePath = savedDemoPath(id, dir);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function saveIdeDemo(demo, dir = DEFAULT_IDE_DEMOS_DIR) {
  const validated = validateIdeDemoInput(demo);
  const filePath = savedDemoPath(validated.id, dir);
  const existing = getIdeDemo(validated.id, dir);
  const now = Date.now();

  const record = {
    ...(existing || {}),
    ...validated,
    createdAt: existing?.createdAt || demo.createdAt || now,
    updatedAt: now,
  };

  if (typeof demo.prompt === "string" && demo.prompt.trim()) {
    record.prompt = demo.prompt.trim().slice(0, MAX_PROMPT_CHARS);
  }
  if (typeof demo.provider === "string" && demo.provider.trim()) {
    record.provider = demo.provider.trim();
  }
  if (typeof demo.model === "string" && demo.model.trim()) {
    record.model = demo.model.trim();
  }
  if (Array.isArray(demo.transportsUsed)) {
    record.transportsUsed = demo.transportsUsed.map((t) => String(t)).slice(0, 32);
  }

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(record, null, 2), "utf8");
  return record;
}

export function deleteIdeDemo(id, dir = DEFAULT_IDE_DEMOS_DIR) {
  const filePath = savedDemoPath(id, dir);
  if (!fs.existsSync(filePath)) return false;
  fs.unlinkSync(filePath);
  return true;
}

function escapeHtmlText(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sanitizeSpecHtmlForHead(specHtml) {
  const trimmed = String(specHtml || "").trim();
  if (!trimmed) return "";
  if (/<script\b/i.test(trimmed)) {
    return trimmed.replace(
      /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi,
      (_full, openTag, body, closeTag) => {
        const safeBody = String(body || "").replace(/<\/script/gi, "<\\/script");
        return `${openTag}${safeBody}${closeTag}`;
      },
    );
  }
  const safeIdl = trimmed.replace(/<\/script/gi, "<\\/script");
  return `<script type="text/spec" data-format="webidl">\n${safeIdl}\n</script>`;
}

export function exportStandaloneIdeHtml(demo) {
  const validated = validateIdeDemoInput(demo);
  const title = escapeHtmlText(validated.title);
  const descriptionMeta = validated.description
    ? `\n  <meta name="description" content="${escapeHtmlText(validated.description)}" />`
    : "";
  const specBlock = sanitizeSpecHtmlForHead(validated.specHtml);
  const headSpec = specBlock ? `\n  ${specBlock.replace(/\n/g, "\n  ")}` : "";
  const safeCss = validated.css.replace(/<\/style/gi, "<\\/style");
  const safeJs = validated.js.replace(/<\/script/gi, "<\\/script");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />${descriptionMeta}
  <title>${title}</title>${headSpec}
  <style>
${safeCss}
  </style>
</head>
<body>
${validated.html}
  <script type="module">
${safeJs}
  </script>
</body>
</html>
`;
}

function slugifyPrompt(prompt, fallback = "ide-demo") {
  const stopWords = new Set([
    "a",
    "an",
    "the",
    "build",
    "create",
    "make",
    "demo",
    "app",
    "mini",
    "using",
    "with",
    "that",
    "for",
    "and",
    "to",
    "of",
    "in",
    "on",
    "my",
    "me",
    "show",
  ]);
  const tokens = String(prompt || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const filtered = tokens.filter((tok) => !stopWords.has(tok));
  const chosen = (filtered.length > 0 ? filtered : tokens).slice(0, 5).join("-");
  const cleaned = chosen.replace(/^-+|-+$/g, "").slice(0, 64);
  if (cleaned && SLUG_RE.test(cleaned)) return cleaned;
  return fallback;
}

function toCamelCase(slug) {
  const parts = String(slug || "customApi")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "customApi";
  const out = parts
    .map((part, idx) => (idx === 0 ? part : part[0].toUpperCase() + part.slice(1)))
    .join("");
  return /^[a-z]/.test(out) ? out : `api${out[0].toUpperCase()}${out.slice(1)}`;
}

function toPascalCase(slug) {
  const camel = toCamelCase(slug);
  return camel[0].toUpperCase() + camel.slice(1);
}

function extractFirstMethodFromSchema(schema) {
  if (!schema || typeof schema !== "object") return "read";
  if (Array.isArray(schema.methods) && schema.methods.length > 0 && typeof schema.methods[0] === "string") {
    return schema.methods[0];
  }
  const text = String(schema.schemaText || "");
  const m = /call\(\s*["'][^"']+["']\s*,\s*["']([A-Za-z_$][A-Za-z0-9_$]*)["']/.exec(text);
  return m ? m[1] : "read";
}

function getLiveTransportSchemas(router) {
  if (!router || typeof router.listTransportSchemas !== "function") return [];
  const raw = router.listTransportSchemas();
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item.name === "string")
    .map((item) => ({
      name: item.name,
      schemaVersion: item.schemaVersion ?? 1,
      description: String(item.description || "").trim(),
      schemaText: String(item.schemaText || "").trim(),
    }));
}

function findMatchingHostTransport(prompt, schemas) {
  const hostSchemas = schemas.filter((s) => s.name.startsWith("host-"));
  if (hostSchemas.length === 0) return null;
  const lowerPrompt = String(prompt || "").toLowerCase();

  for (const schema of hostSchemas) {
    if (lowerPrompt.includes(schema.name.toLowerCase())) {
      return schema;
    }
    const stripped = schema.name.replace(/^host-/, "");
    if (stripped.length >= 3 && lowerPrompt.includes(stripped.replace(/-/g, " "))) {
      return schema;
    }
  }

  let best = null;
  let bestScore = 0;
  const promptWords = new Set(
    lowerPrompt
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 3),
  );

  for (const schema of hostSchemas) {
    const schemaTokens = `${schema.name.replace(/^host-/, "")} ${schema.description}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 3);
    let score = 0;
    for (const tok of new Set(schemaTokens)) {
      if (promptWords.has(tok)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = schema;
    }
  }

  return bestScore > 0 ? best : null;
}

function buildSpecBlock({ mount, transport, interfaceName, methodName, paramDecl = "" }) {
  const idl = [
    "[Exposed=Window]",
    `interface ${interfaceName} {`,
    `  Promise<object> ${methodName}(${paramDecl});`,
    "};",
  ].join("\n");
  return `<script type="text/spec" data-mount="${mount}" data-transport="${transport}" data-format="webidl">\n${idl}\n</script>`;
}

function buildSpecVariantFromStarter(starter, { transport, mount, interfaceName, methodName, callExpr, paramDecl = "" }) {
  const specHtml = buildSpecBlock({ mount, transport, interfaceName, methodName, paramDecl });
  return {
    id: `${starter.id}-spec`,
    title: `${starter.title} (Spec Mode)`,
    description: `${starter.description} Declares ${mount} via <script type="text/spec"> backed by ${transport}.`,
    apiStyle: "spec",
    specHtml,
    html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>${escapeHtmlText(starter.title)} (Spec Mode)</h1>
        <p class="subtitle">Uses declarative WebIDL mounted at ${escapeHtmlText(mount)} over ${escapeHtmlText(transport)}.</p>
      </div>
      <span class="badge ok mono">${escapeHtmlText(transport)}</span>
    </div>
  </section>
  <section class="card">
    <div class="row">
      <button type="button" id="invoke-spec-btn">Invoke ${escapeHtmlText(mount)}.${escapeHtmlText(methodName)}()</button>
    </div>
    <p class="status-line" id="spec-status" style="margin-top: 10px;">Ready to invoke ${escapeHtmlText(mount)}.</p>
  </section>
  <section class="card">
    <h2>Live Response</h2>
    <pre class="mono output-box" id="spec-output">No calls yet.</pre>
  </section>
</main>`,
    css: `${SHARED_APP_CSS_BASE}
.output-box {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  background: var(--panel-alt);
  border: 1px solid var(--border);
  overflow-x: auto;
  font-size: 0.84rem;
}`,
    js: `const invokeBtn = document.getElementById("invoke-spec-btn");
const statusEl = document.getElementById("spec-status");
const outputEl = document.getElementById("spec-output");

async function runSpecCall() {
  statusEl.textContent = "Calling ${mount}.${methodName}()...";
  try {
    const result = await ${callExpr};
    outputEl.textContent = JSON.stringify(result, null, 2);
    statusEl.textContent = "Spec capability call completed.";
  } catch (err) {
    outputEl.textContent = String(err?.message || err);
    statusEl.textContent = "Spec capability call failed.";
  }
}

invokeBtn.addEventListener("click", () => runSpecCall());
runSpecCall();`,
  };
}

function buildHostTransportMockDemo({ prompt, apiStyle, hostSchema, schemas }) {
  const shortSlug = hostSchema.name.replace(/^host-/, "");
  const camelName = toCamelCase(shortSlug);
  const ifaceName = `${toPascalCase(shortSlug)}Capability`;
  const methodName = extractFirstMethodFromSchema(hostSchema);
  const id = slugifyPrompt(`${shortSlug}-${apiStyle}`, `${shortSlug}-demo`);
  const title = `${toPascalCase(shortSlug)} Live Workbench`;
  const description = `Interactive workbench wired to runtime host transport '${hostSchema.name}' (${hostSchema.description || "custom host capability"}).`;

  const specHtml =
    apiStyle === "spec"
      ? buildSpecBlock({
          mount: `navigator.${camelName}`,
          transport: hostSchema.name,
          interfaceName: ifaceName,
          methodName,
          paramDecl: "optional object params = {}",
        })
      : "";

  const isDns = hostSchema.name === "host-dns-lookup" || /\bdns\b/i.test(hostSchema.name);
  const proxyCallExpr = isDns
    ? `window.network.dns.lookup(inputVal || "paul.kinlan.me")`
    : `window.api.${camelName}.${methodName}(payload)`;
  const specCallExpr = isDns
    ? `navigator.${camelName}.${methodName}({ hostname: inputVal || "paul.kinlan.me", recordType: "A" })`
    : `navigator.${camelName}.${methodName}(payload)`;
  const callExpr = apiStyle === "spec" ? specCallExpr : proxyCallExpr;
  const liveHostNames = schemas.filter((s) => s.name.startsWith("host-")).map((s) => s.name);

  return {
    demo: {
      id,
      title,
      description,
      apiStyle,
      specHtml,
      html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>${escapeHtmlText(title)}</h1>
        <p class="subtitle">${escapeHtmlText(hostSchema.description || prompt)}</p>
      </div>
      <span class="badge ok mono">${escapeHtmlText(hostSchema.name)}</span>
    </div>
  </section>

  <section class="card">
    <form id="host-form" class="row">
      <label for="host-arg-input">${isDns ? "Hostname" : "Input JSON / Token"}</label>
      <input id="host-arg-input" value="${isDns ? "paul.kinlan.me" : ""}" placeholder="${isDns ? "paul.kinlan.me" : '{"sample": true}'}" />
      <button type="submit">Call ${escapeHtmlText(methodName)}()</button>
    </form>
    <p class="status-line" id="host-status" style="margin-top: 8px;">Bound to live transport ${escapeHtmlText(hostSchema.name)} (${escapeHtmlText(apiStyle)} mode).</p>
  </section>

  <section class="card">
    <h2>Active Host Transports</h2>
    <div class="row" id="host-transport-chips"></div>
  </section>

  <section class="card">
    <h2>Result</h2>
    <pre class="mono output-box" id="host-output">Waiting for invocation...</pre>
  </section>
</main>`,
      css: `${SHARED_APP_CSS_BASE}
#host-arg-input { flex: 1 1 220px; }
.output-box {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  background: var(--panel-alt);
  border: 1px solid var(--border);
  overflow-x: auto;
  font-size: 0.84rem;
}`,
      js: `const LIVE_HOST_TRANSPORTS = ${JSON.stringify(liveHostNames)};
const TARGET_TRANSPORT = ${JSON.stringify(hostSchema.name)};
const form = document.getElementById("host-form");
const argInput = document.getElementById("host-arg-input");
const statusEl = document.getElementById("host-status");
const outputEl = document.getElementById("host-output");
const chipRow = document.getElementById("host-transport-chips");

function renderTransportChips() {
  const chips = LIVE_HOST_TRANSPORTS.map((name) => {
    const span = document.createElement("span");
    span.className = \`badge mono\${name === TARGET_TRANSPORT ? " ok" : ""}\`;
    span.textContent = name;
    return span;
  });
  chipRow.replaceChildren(...chips);
}

async function invokeTransport() {
  const inputVal = argInput.value.trim();
  let payload = {};
  if (inputVal) {
    try {
      payload = JSON.parse(inputVal);
    } catch {
      payload = { input: inputVal };
    }
  }
  statusEl.textContent = \`Invoking \${TARGET_TRANSPORT}.${methodName}()...\`;
  try {
    const res = await ${callExpr};
    outputEl.textContent = JSON.stringify(res, null, 2);
    statusEl.textContent = \`Call to \${TARGET_TRANSPORT}.${methodName}() succeeded.\`;
  } catch (err) {
    outputEl.textContent = String(err?.message || err);
    statusEl.textContent = \`Call failed: \${err?.message || String(err)}\`;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  invokeTransport();
});

renderTransportChips();
invokeTransport();`,
    },
    matchedTransports: [hostSchema.name],
  };
}

function buildGenericMockDemo({ prompt, apiStyle, schemas }) {
  const id = slugifyPrompt(prompt, "custom-api-workbench");
  const camelName = toCamelCase(id);
  const ifaceName = `${toPascalCase(id)}Workbench`;
  const cleanPrompt = String(prompt || "").trim();
  const titleWords = id
    .split("-")
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
  const title = `${titleWords} Workbench`;

  const hostSchemas = schemas.filter((s) => s.name.startsWith("host-"));
  const selectedSchema = hostSchemas[0] || schemas[0] || null;
  const selectedTransport = selectedSchema?.name || "pure-js";
  const selectedMethod = selectedSchema ? extractFirstMethodFromSchema(selectedSchema) : "inspect";
  const allTransportNames = schemas.map((s) => s.name);

  const specHtml =
    apiStyle === "spec"
      ? buildSpecBlock({
          mount: `navigator.${camelName}`,
          transport: selectedTransport,
          interfaceName: ifaceName,
          methodName: selectedMethod,
          paramDecl: "optional object options = {}",
        })
      : "";

  const proxyCall = selectedSchema
    ? `window.api.${toCamelCase(selectedSchema.name.replace(/^(?:host|os|macos|win|linux)-/, ""))}.${selectedMethod}({ query })`
    : `window.api.${camelName}.run({ query })`;
  const specCall = `navigator.${camelName}.${selectedMethod}({ query })`;

  return {
    demo: {
      id,
      title,
      description: `Generated ${apiStyle}-mode workbench for prompt: ${cleanPrompt.slice(0, 140)}`,
      apiStyle,
      specHtml,
      html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>${escapeHtmlText(title)}</h1>
        <p class="subtitle">${escapeHtmlText(cleanPrompt)}</p>
      </div>
      <span class="badge ok mono">${escapeHtmlText(apiStyle)} mode</span>
    </div>
  </section>

  <section class="card">
    <form id="workbench-form" class="row">
      <label for="query-input">Prompt Input</label>
      <input id="query-input" value="${escapeHtmlText(id)}" />
      <button type="submit">Run Capability</button>
    </form>
    <p class="status-line" id="workbench-status" style="margin-top: 8px;">Ready to execute ${escapeHtmlText(selectedTransport)}.</p>
  </section>

  <section class="card">
    <h2>Detected Runtime Transports</h2>
    <div class="row" id="transport-list"></div>
  </section>

  <section class="card">
    <h2>Response Payload</h2>
    <pre class="mono output-box" id="workbench-output">Waiting for run...</pre>
  </section>
</main>`,
      css: `${SHARED_APP_CSS_BASE}
#query-input { flex: 1 1 220px; }
.output-box {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  background: var(--panel-alt);
  border: 1px solid var(--border);
  overflow-x: auto;
  font-size: 0.84rem;
}`,
      js: `const AVAILABLE_TRANSPORTS = ${JSON.stringify(allTransportNames)};
const form = document.getElementById("workbench-form");
const queryInput = document.getElementById("query-input");
const statusEl = document.getElementById("workbench-status");
const outputEl = document.getElementById("workbench-output");
const transportList = document.getElementById("transport-list");

function renderTransports() {
  if (AVAILABLE_TRANSPORTS.length === 0) {
    const empty = document.createElement("span");
    empty.className = "badge";
    empty.textContent = "pure-js (no host transports mounted)";
    transportList.replaceChildren(empty);
    return;
  }
  const nodes = AVAILABLE_TRANSPORTS.map((name) => {
    const span = document.createElement("span");
    span.className = \`badge mono\${name.startsWith("host-") ? " ok" : ""}\`;
    span.textContent = name;
    return span;
  });
  transportList.replaceChildren(...nodes);
}

async function runQuery() {
  const query = queryInput.value.trim() || ${JSON.stringify(id)};
  statusEl.textContent = \`Running query '\${query}'...\`;
  try {
    const res = await ${apiStyle === "spec" ? specCall : proxyCall};
    outputEl.textContent = JSON.stringify(res, null, 2);
    statusEl.textContent = "Capability call completed.";
  } catch (err) {
    outputEl.textContent = String(err?.message || err);
    statusEl.textContent = \`Capability call failed: \${err?.message || String(err)}\`;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  runQuery();
});

renderTransports();
runQuery();`,
    },
    matchedTransports: selectedSchema ? [selectedSchema.name] : [],
  };
}

function generateMockIdeDemo({ prompt, apiStyle, schemas }) {
  const lower = String(prompt || "").toLowerCase();
  const byId = new Map(IDE_DEMO_STARTERS.map((s) => [s.id, s]));
  const availableNames = new Set(schemas.map((s) => s.name));

  // 1. Direct match against any dynamically hot-registered host-* transport (excluding generic DNS handled below unless explicitly requested)
  const matchedHost = findMatchingHostTransport(prompt, schemas);
  if (matchedHost && matchedHost.name !== "host-dns-lookup") {
    return buildHostTransportMockDemo({ prompt, apiStyle, hostSchema: matchedHost, schemas });
  }

  // 2. DNS / domain lookup prompts
  if (/\b(dns|domain|hostname|nslookup|dig|mx|aaaa|txt\s+record|resolver)\b/i.test(lower)) {
    const dnsStarter = byId.get("dns-inspector");
    const dnsTransport = availableNames.has("host-dns-lookup")
      ? "host-dns-lookup"
      : availableNames.has("os-continuity-network")
        ? "os-continuity-network"
        : "pure-js";
    if (apiStyle === "spec") {
      return {
        demo: buildSpecVariantFromStarter(dnsStarter, {
          transport: dnsTransport,
          mount: "navigator.dnsInspector",
          interfaceName: "DnsInspector",
          methodName: "lookup",
          paramDecl: 'DOMString hostname, optional object options = {}',
          callExpr: 'navigator.dnsInspector.lookup("paul.kinlan.me", { recordType: "A" })',
        }),
        matchedTransports: dnsTransport === "pure-js" ? [] : [dnsTransport],
      };
    }
    const hostList = schemas.filter((s) => s.name.startsWith("host-")).map((s) => s.name);
    const jsWithBanner =
      hostList.length > 0
        ? `// Live host transports detected: ${hostList.join(", ")}\n${dnsStarter.js}`
        : dnsStarter.js;
    return {
      demo: {
        id: dnsStarter.id,
        title: dnsStarter.title,
        description: dnsStarter.description,
        apiStyle: "proxy",
        specHtml: "",
        html: dnsStarter.html,
        css: dnsStarter.css,
        js: jsWithBanner,
      },
      matchedTransports: [
        ...(availableNames.has("host-dns-lookup") ? ["host-dns-lookup"] : []),
        ...(availableNames.has("os-continuity-network") ? ["os-continuity-network"] : []),
      ],
    };
  }

  // 3. Haptic / beat / rhythm / bpm / synth prompts
  if (/\b(haptic|haptics|beat|rhythm|bpm|synth|tactile|drum|pad|heart\s*rate)\b/i.test(lower)) {
    const starter = byId.get("haptic-bpm-pad");
    if (apiStyle === "spec") {
      return {
        demo: buildSpecVariantFromStarter(starter, {
          transport: availableNames.has("macos-haptics") ? "macos-haptics" : "pure-js",
          mount: "navigator.hapticPad",
          interfaceName: "HapticPad",
          methodName: "pulse",
          paramDecl: 'optional DOMString pattern = "alignment"',
          callExpr: 'navigator.hapticPad.pulse("alignment")',
        }),
        matchedTransports: availableNames.has("macos-haptics") ? ["macos-haptics"] : [],
      };
    }
    return {
      demo: {
        id: starter.id,
        title: starter.title,
        description: starter.description,
        apiStyle: "proxy",
        specHtml: "",
        html: starter.html,
        css: starter.css,
        js: starter.js,
      },
      matchedTransports: ["macos-haptics", "ble-gatt", "macos-thermal"].filter((t) =>
        availableNames.has(t),
      ),
    };
  }

  // 4. Ambient / timer / focus / pomodoro / presence / dnd prompts
  if (/\b(ambient|lux|light|timer|pomodoro|focus|dnd|presence|do\s+not\s+disturb)\b/i.test(lower)) {
    const starter = byId.get("ambient-focus-timer");
    if (apiStyle === "spec") {
      return {
        demo: buildSpecVariantFromStarter(starter, {
          transport: availableNames.has("macos-ambient-light") ? "macos-ambient-light" : "pure-js",
          mount: "navigator.ambientFocus",
          interfaceName: "AmbientFocus",
          methodName: "read",
          callExpr: "navigator.ambientFocus.read()",
        }),
        matchedTransports: availableNames.has("macos-ambient-light") ? ["macos-ambient-light"] : [],
      };
    }
    return {
      demo: {
        id: starter.id,
        title: starter.title,
        description: starter.description,
        apiStyle: "proxy",
        specHtml: "",
        html: starter.html,
        css: starter.css,
        js: starter.js,
      },
      matchedTransports: ["macos-ambient-light", "os-presence"].filter((t) =>
        availableNames.has(t),
      ),
    };
  }

  // 5. Desktop / dock / notification / hotkey / build / hud prompts
  if (/\b(desktop|dock|notification|toast|hotkey|build|hud|accelerator|budget)\b/i.test(lower)) {
    const starter = byId.get("desktop-build-hud");
    if (apiStyle === "spec") {
      return {
        demo: buildSpecVariantFromStarter(starter, {
          transport: availableNames.has("os-desktop-shell") ? "os-desktop-shell" : "pure-js",
          mount: "navigator.buildHud",
          interfaceName: "BuildHudShell",
          methodName: "getShellState",
          callExpr: "navigator.buildHud.getShellState()",
        }),
        matchedTransports: availableNames.has("os-desktop-shell") ? ["os-desktop-shell"] : [],
      };
    }
    return {
      demo: {
        id: starter.id,
        title: starter.title,
        description: starter.description,
        apiStyle: "proxy",
        specHtml: "",
        html: starter.html,
        css: starter.css,
        js: starter.js,
      },
      matchedTransports: ["os-desktop-shell", "os-accelerator"].filter((t) =>
        availableNames.has(t),
      ),
    };
  }

  // 6. Vision / OCR / translate / scratchpad / summarize / file workspace prompts
  if (/\b(vision|ocr|translat|summar|scratchpad|workspace|finder|analyze\s+text|local\s+ai)\b/i.test(lower)) {
    const starter = byId.get("local-ai-scratchpad");
    if (apiStyle === "spec") {
      return {
        demo: buildSpecVariantFromStarter(starter, {
          transport: availableNames.has("os-local-ai-vision") ? "os-local-ai-vision" : "pure-js",
          mount: "navigator.localScratchpad",
          interfaceName: "LocalScratchpad",
          methodName: "analyzeText",
          paramDecl: "DOMString text",
          callExpr: 'navigator.localScratchpad.analyzeText("Local spec runtime analysis check.")',
        }),
        matchedTransports: availableNames.has("os-local-ai-vision") ? ["os-local-ai-vision"] : [],
      };
    }
    return {
      demo: {
        id: starter.id,
        title: starter.title,
        description: starter.description,
        apiStyle: "proxy",
        specHtml: "",
        html: starter.html,
        css: starter.css,
        js: starter.js,
      },
      matchedTransports: ["os-local-ai-vision", "os-file-workspace"].filter((t) =>
        availableNames.has(t),
      ),
    };
  }

  // 7. Generic custom workbench incorporating user prompt tokens and live router schemas
  return buildGenericMockDemo({ prompt, apiStyle, schemas });
}

function buildCanonicalSpecHtml(specContext) {
  const mount = String(specContext?.mount || "").trim() || "navigator.customApi";
  const transport = String(specContext?.transport || "auto").trim() || "auto";
  const idl = String(specContext?.idl || "").trim();
  const notes = String(specContext?.notes || "").trim();
  const bodyLines = idl ? [idl] : [`[Exposed=Window]\ninterface CustomCapability { Promise<object> read(); };`];
  if (notes) {
    bodyLines.push("", "Notes:", notes);
  }
  const openTag = "<" + 'script type="text/spec"';
  const closeTag = "</" + "script>";
  return [
    openTag,
    `        data-mount="${mount}"`,
    `        data-transport="${transport}"`,
    '        data-format="webidl">',
    bodyLines.join("\n"),
    closeTag,
  ].join("\n");
}

function buildMethodParamHints(idlText, enums = []) {
  const enumMap = new Map((enums || []).map((e) => [e.name, e.values || []]));
  const hints = {};
  const re = /(?:static\s+)?(?:[A-Za-z0-9_<>\[\]?]+\s+)+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^)]*)\)\s*;/g;
  for (const m of String(idlText || "").matchAll(re)) {
    const methodName = m[1];
    const paramsRaw = m[2].trim();
    const params = [];
    if (paramsRaw) {
      for (const rawPart of paramsRaw.split(",")) {
        const clean = rawPart.trim();
        if (!clean) continue;
        const eqIdx = clean.indexOf("=");
        const lhs = (eqIdx >= 0 ? clean.slice(0, eqIdx) : clean).replace(/^\s*optional\s+/i, "").trim();
        const defaultRaw = eqIdx >= 0 ? clean.slice(eqIdx + 1).trim() : "";
        const tokens = lhs.split(/\s+/);
        const paramName = tokens.pop() || "arg";
        const paramType = tokens.join(" ").replace(/[?]+$/, "");
        const enumValues = enumMap.get(paramType) || null;
        params.push({
          name: paramName,
          type: paramType,
          optional: /\boptional\b/i.test(clean) || eqIdx >= 0,
          defaultRaw: defaultRaw.replace(/^["']|["']$/g, ""),
          enumValues,
        });
      }
    }
    hints[methodName] = params;
  }
  return hints;
}

function canCompileAsyncBody(source) {
  const code = String(source || "").trim();
  if (!code) return false;
  try {
    new vm.Script(`async function __checkSample(console) {\n${code}\n}`);
    return true;
  } catch {
    return false;
  }
}

export function buildIdlSpecDemo({ specContext = {}, prompt = "" } = {}) {
  const mount = String(specContext?.mount || "").trim() || "navigator.customApi";
  const slugBase = String(specContext?.slug || "").trim() || slugifyPrompt(mount, "custom-idl");
  const id = slugifyPrompt(`${slugBase}-idl-demo`, "idl-demo");
  const title = String(specContext?.title || "").trim() || mount;
  const transport = String(specContext?.transport || "auto").trim() || "auto";
  const idl = String(specContext?.idl || "").trim();
  const notes = String(specContext?.notes || "").trim();
  const sampleTest = String(specContext?.sampleTest || "").trim();
  const customGoal = String(prompt || "").trim();
  const contract = parseWebIdlContract(idl, mount);
  const specHtml = buildCanonicalSpecHtml({ mount, transport, idl, notes });

  const isSignals = mount === "window.Signal" || (/\bSignal\.State\b/.test(idl) && /\bComputed\b/.test(idl));
  if (isSignals) {
    return {
      demo: {
        id,
        title: `${title} Interactive App`,
        description: `Live reactive counter built on ${mount} (Signal.State & Signal.Computed).`,
        apiStyle: "spec",
        specHtml,
        html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>${escapeHtmlText(title)}</h1>
        <p class="subtitle">Reactive graph running live on <code class="mono">${escapeHtmlText(mount)}</code> (${escapeHtmlText(transport)}).</p>
      </div>
      <span class="badge ok mono" id="sig-mount-badge">Checking...</span>
    </div>
  </section>

  <section class="card">
    <h2>Interactive Signal Counter</h2>
    <div class="stat-grid">
      <div class="stat"><div class="stat-label">count = new Signal.State()</div><div class="stat-val" id="sig-count">--</div></div>
      <div class="stat"><div class="stat-label">doubled = Signal.Computed()</div><div class="stat-val" id="sig-doubled">--</div></div>
      <div class="stat"><div class="stat-label">parity = Signal.Computed()</div><div class="stat-val" id="sig-parity">--</div></div>
    </div>
    <div class="row" style="margin-top: 12px;">
      <button type="button" id="sig-dec">-1</button>
      <button type="button" id="sig-inc">+1</button>
      <button type="button" id="sig-inc5">+5</button>
      <button type="button" class="secondary" id="sig-reset">Reset to 2</button>
    </div>
    <p class="status-line" id="sig-status" style="margin-top: 10px;">Initializing Signal graph...</p>
  </section>
</main>`,
        css: `${SHARED_APP_CSS_BASE}
.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}
.stat {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-alt);
  padding: 10px 12px;
}
.stat-label { font-size: 0.74rem; color: var(--muted); font-family: ui-monospace, SFMono-Regular, monospace; }
.stat-val { font-size: 1.45rem; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }`,
        js: `const MOUNT = ${JSON.stringify(mount)};
const badgeEl = document.getElementById("sig-mount-badge");
const countEl = document.getElementById("sig-count");
const doubledEl = document.getElementById("sig-doubled");
const parityEl = document.getElementById("sig-parity");
const statusEl = document.getElementById("sig-status");

function resolveMount(pathStr) {
  const parts = String(pathStr || "").split(".");
  let cur = parts[0] === "navigator" ? navigator : parts[0] === "window" ? window : undefined;
  for (let i = 1; i < parts.length && cur != null; i += 1) cur = cur[parts[i]];
  return cur;
}

const sigApi = resolveMount(MOUNT);
if (!sigApi || typeof sigApi.State !== "function" || typeof sigApi.Computed !== "function") {
  badgeEl.textContent = "Not mounted";
  badgeEl.className = "badge err";
  statusEl.textContent = MOUNT + " is not mounted yet. Click Save & Synthesize first.";
} else {
  badgeEl.textContent = "Mounted live";
  badgeEl.className = "badge ok";
  const count = new sigApi.State(2);
  const doubled = new sigApi.Computed(() => count.get() * 2);
  const parity = new sigApi.Computed(() => (count.get() % 2 === 0 ? "even" : "odd"));

  function syncUi(reason) {
    const val = count.get();
    countEl.textContent = String(val);
    doubledEl.textContent = String(doubled.get());
    parityEl.textContent = String(parity.get());
    statusEl.textContent = reason + ": count=" + val + ", doubled=" + doubled.get() + ", parity=" + parity.get();
  }

  document.getElementById("sig-dec").addEventListener("click", () => { count.set(count.get() - 1); syncUi("Decremented"); });
  document.getElementById("sig-inc").addEventListener("click", () => { count.set(count.get() + 1); syncUi("Incremented"); });
  document.getElementById("sig-inc5").addEventListener("click", () => { count.set(count.get() + 5); syncUi("Added +5"); });
  document.getElementById("sig-reset").addEventListener("click", () => { count.set(2); syncUi("Reset"); });
  syncUi("Initialized reactive graph");
}`,
      },
      matchedTransports: transport && transport !== "auto" && transport !== "pure-js" ? [transport] : [],
    };
  }

  const paramHints = buildMethodParamHints(idl, contract.enums);
  const methodsMeta = (contract.methods || []).filter((m) => !m.isStatic).map((m) => ({
    name: m.name,
    requiredArgs: m.requiredArgs || 0,
    returnsPromise: Boolean(m.returnsPromise),
    params: paramHints[m.name] || [],
  }));
  const attrNames = (contract.attributes || []).filter((a) => !a.isStatic).map((a) => a.name);
  const sampleValid = canCompileAsyncBody(sampleTest);
  const hasAttrs = attrNames.length > 0 && !contract.isConstructor;
  const hasMethods = methodsMeta.length > 0 && !contract.isConstructor;
  const hasSampleSection = Boolean(sampleValid || contract.isConstructor);

  const sampleFnLine = sampleValid
    ? `async function runSampleSnippet(logFn) {\n  const console = { log: (...a) => logFn(a), info: (...a) => logFn(a), warn: (...a) => logFn(a), error: (...a) => logFn(a) };\n${sampleTest}\n}`
    : `async function runSampleSnippet() {\n  return resolveTarget();\n}`;

  return {
    demo: {
      id,
      title: `${title} Interactive App`,
      description: customGoal
        ? `${customGoal.slice(0, 110)} (mounted on ${mount})`
        : `Auto-generated interactive app exercising ${mount} (${transport}).`,
      apiStyle: "spec",
      specHtml,
      html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>${escapeHtmlText(title)}</h1>
        <p class="subtitle">${escapeHtmlText(customGoal || notes || `Interactive WebIDL workspace for ${mount}.`)}</p>
      </div>
      <div class="row">
        <span class="badge mono">${escapeHtmlText(mount)}</span>
        <span class="badge" id="idl-api-badge">${escapeHtmlText(transport)}</span>
      </div>
    </div>
  </section>

  ${hasAttrs ? `<section class="card">
    <div class="header">
      <h2>Live Attributes</h2>
      <button type="button" class="secondary" id="refresh-attrs-btn">Refresh</button>
    </div>
    <div class="stat-grid" id="attr-grid"></div>
  </section>` : ""}

  ${hasMethods ? `<section class="card">
    <h2>Interactive Method Calls</h2>
    <div class="method-stack" id="method-controls"></div>
  </section>` : ""}

  ${hasSampleSection ? `<section class="card">
    <div class="header">
      <h2>Quick Demo Scenario</h2>
      <button type="button" id="run-sample-btn">Run Demo Scenario</button>
    </div>
    <p class="status-line" id="sample-status" style="margin-top:8px">Click Run Demo Scenario to exercise ${escapeHtmlText(mount)}.</p>
  </section>` : ""}

  <section class="card">
    <div class="header">
      <h2>Live Output</h2>
      <span class="badge" id="run-state-badge">Idle</span>
    </div>
    <pre class="mono output-box" id="api-output">Ready — click an action above to invoke ${escapeHtmlText(mount)}.</pre>
    ${contract.inheritsEventTarget ? `<h2 style="margin-top:12px">Event Feed</h2>
    <pre class="mono output-box" id="api-events">Listening for change/reading/update events...</pre>` : ""}
  </section>
</main>`,
      css: `${SHARED_APP_CSS_BASE}
.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
  margin-top: 10px;
}
.stat {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-alt);
  padding: 8px 10px;
}
.stat-label { font-size: 0.74rem; color: var(--muted); font-family: ui-monospace, SFMono-Regular, monospace; }
.stat-val { font-size: 0.96rem; font-weight: 600; margin-top: 3px; word-break: break-word; }
.method-stack { display: flex; flex-direction: column; gap: 8px; }
.method-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--panel-alt); }
.method-row .mono { min-width: 140px; font-weight: 600; font-size: 0.84rem; }
.method-row input, .method-row select { flex: 1 1 180px; }
.output-box {
  margin: 8px 0 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--panel-alt);
  border: 1px solid var(--border);
  overflow-x: auto;
  max-height: 220px;
  font-size: 0.82rem;
}`,
      js: `const MOUNT = ${JSON.stringify(mount)};
const ATTR_NAMES = ${JSON.stringify(attrNames)};
const METHODS = ${JSON.stringify(methodsMeta)};
const INHERITS_ET = ${Boolean(contract.inheritsEventTarget)};
const IS_CTOR = ${Boolean(contract.isConstructor)};

const apiBadge = document.getElementById("idl-api-badge");
const runBadge = document.getElementById("run-state-badge");
const outputEl = document.getElementById("api-output");
const attrGrid = document.getElementById("attr-grid");
const refreshAttrsBtn = document.getElementById("refresh-attrs-btn");
const methodControlsEl = document.getElementById("method-controls");
const runSampleBtn = document.getElementById("run-sample-btn");
const sampleStatusEl = document.getElementById("sample-status");
const eventsEl = document.getElementById("api-events");

function resolveTarget() {
  const parts = String(MOUNT || "").split(".");
  let cur = parts[0] === "navigator" ? navigator : parts[0] === "window" ? window : undefined;
  for (let i = 1; i < parts.length && cur != null; i += 1) cur = cur[parts[i]];
  return cur;
}

function safeFormat(val) {
  if (typeof val === "string") return val;
  try {
    return JSON.stringify(val, (_k, v) => {
      if (typeof v === "function") return "[Function]";
      if (v instanceof Uint8Array) return Array.from(v);
      return v;
    }, 2);
  } catch {
    return String(val);
  }
}

${sampleFnLine}

function refreshAttributes() {
  const target = resolveTarget();
  if (!attrGrid) return;
  if (!target) {
    attrGrid.replaceChildren();
    return;
  }
  const cards = ATTR_NAMES.map((name) => {
    const box = document.createElement("div");
    box.className = "stat";
    const lbl = document.createElement("div");
    lbl.className = "stat-label";
    lbl.textContent = name;
    const valEl = document.createElement("div");
    valEl.className = "stat-val";
    try {
      const v = target[name];
      valEl.textContent = v === undefined ? "undefined" : v === null ? "null" : typeof v === "object" ? safeFormat(v) : String(v);
    } catch (err) {
      valEl.textContent = "Error: " + (err?.message || err);
    }
    box.append(lbl, valEl);
    return box;
  });
  attrGrid.replaceChildren(...cards);
}

function parseInputArgs(methodDef, controlNodes) {
  const args = [];
  for (const ctrl of controlNodes) {
    if (ctrl.tagName === "SELECT") {
      args.push(ctrl.value);
      continue;
    }
    const raw = ctrl.value.trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (controlNodes.length === 1 && Array.isArray(parsed)) return parsed;
      args.push(parsed);
    } catch {
      args.push(raw);
    }
  }
  return args;
}

function defaultPlaceholderForParam(p) {
  const lowerName = String(p.name || "").toLowerCase();
  if (lowerName.includes("host")) return "paul.kinlan.me";
  if (lowerName.includes("text") || lowerName.includes("query")) return "Hello Spec Runtime";
  if (p.type && /boolean/i.test(p.type)) return "true";
  if (p.type && /short|long|double|float|number/i.test(p.type)) return p.defaultRaw || "100";
  if (p.type && /object|record|options/i.test(p.type)) return "{}";
  return p.defaultRaw || "";
}

function renderMethods() {
  if (!methodControlsEl) return;
  const rows = METHODS.map((m) => {
    const row = document.createElement("div");
    row.className = "method-row";
    const label = document.createElement("span");
    label.className = "mono";
    label.textContent = m.name + "()";
    row.append(label);

    const ctrls = [];
    if (m.params && m.params.length > 0) {
      for (const p of m.params) {
        if (Array.isArray(p.enumValues) && p.enumValues.length > 0) {
          const sel = document.createElement("select");
          sel.setAttribute("aria-label", m.name + " " + p.name);
          for (const ev of p.enumValues) {
            const opt = document.createElement("option");
            opt.value = ev;
            opt.textContent = p.name + ": " + ev;
            if (p.defaultRaw && p.defaultRaw === ev) opt.selected = true;
            sel.append(opt);
          }
          row.append(sel);
          ctrls.push(sel);
        } else {
          const inp = document.createElement("input");
          inp.type = "text";
          inp.placeholder = p.name + " (" + (p.type || "any") + ")";
          inp.value = defaultPlaceholderForParam(p);
          inp.setAttribute("aria-label", m.name + " " + p.name);
          row.append(inp);
          ctrls.push(inp);
        }
      }
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Call " + m.name + "()";
    btn.addEventListener("click", async () => {
      const target = resolveTarget();
      if (!target || typeof target[m.name] !== "function") {
        runBadge.textContent = "Not mounted";
        runBadge.className = "badge err";
        outputEl.textContent = MOUNT + "." + m.name + " is not available yet.";
        return;
      }
      const args = parseInputArgs(m, ctrls);
      const t0 = performance.now();
      runBadge.textContent = "Running...";
      runBadge.className = "badge warn";
      try {
        const res = await target[m.name](...args);
        const ms = Math.round(performance.now() - t0);
        runBadge.textContent = "OK (" + ms + "ms)";
        runBadge.className = "badge ok";
        outputEl.textContent = "// " + MOUNT + "." + m.name + "(" + args.map((a) => JSON.stringify(a)).join(", ") + ")\\n" + (res === undefined ? "(completed — undefined)" : safeFormat(res));
        refreshAttributes();
      } catch (err) {
        const ms = Math.round(performance.now() - t0);
        runBadge.textContent = (err?.code || err?.name || "Error") + " (" + ms + "ms)";
        runBadge.className = "badge err";
        outputEl.textContent = (err?.code || err?.name || "Error") + ": " + (err?.message || err);
      }
    });
    row.append(btn);
    return row;
  });
  methodControlsEl.replaceChildren(...rows);
}

async function triggerSampleRun() {
  const target = resolveTarget();
  if (!target) {
    apiBadge.textContent = "Not mounted";
    apiBadge.className = "badge err";
    if (sampleStatusEl) sampleStatusEl.textContent = MOUNT + " is not mounted yet. Synthesize & Mount above first.";
    return;
  }
  const logLines = [];
  const t0 = performance.now();
  runBadge.textContent = "Running sample...";
  runBadge.className = "badge warn";
  try {
    const out = await runSampleSnippet((args) => logLines.push(args.map(safeFormat).join(" ")));
    const ms = Math.round(performance.now() - t0);
    runBadge.textContent = "OK (" + ms + "ms)";
    runBadge.className = "badge ok";
    const lines = [];
    if (logLines.length) lines.push(...logLines);
    if (out !== undefined) lines.push(safeFormat(out));
    outputEl.textContent = lines.length ? lines.join("\\n") : "(completed — undefined)";
    if (sampleStatusEl) sampleStatusEl.textContent = "Sample executed cleanly in " + ms + "ms.";
    refreshAttributes();
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    runBadge.textContent = (err?.code || err?.name || "Error") + " (" + ms + "ms)";
    runBadge.className = "badge err";
    outputEl.textContent = (err?.code || err?.name || "Error") + ": " + (err?.message || err);
    if (sampleStatusEl) sampleStatusEl.textContent = "Note: " + (err?.message || err);
  }
}

function initDemo() {
  const target = resolveTarget();
  if (target) {
    apiBadge.textContent = IS_CTOR ? "Constructor mounted" : "Mounted live";
    apiBadge.className = "badge ok";
    if (INHERITS_ET && typeof target.addEventListener === "function" && eventsEl) {
      const eventLines = [];
      for (const evtType of ["change", "reading", "update", "tick", "statechange", "error"]) {
        target.addEventListener(evtType, (ev) => {
          const ts = new Date().toISOString().slice(11, 23);
          const detail = ev?.detail !== undefined ? " " + safeFormat(ev.detail) : "";
          eventLines.unshift("[" + ts + "] " + evtType + detail);
          if (eventLines.length > 20) eventLines.length = 20;
          eventsEl.textContent = eventLines.join("\\n");
          refreshAttributes();
        });
      }
    }
  } else {
    apiBadge.textContent = "Not mounted";
    apiBadge.className = "badge warn";
  }

  refreshAttributes();
  renderMethods();
  if (refreshAttrsBtn) refreshAttrsBtn.addEventListener("click", refreshAttributes);
  if (runSampleBtn) runSampleBtn.addEventListener("click", triggerSampleRun);

  if (target) {
    if (sampleStatusEl && ${Boolean(sampleValid)}) {
      triggerSampleRun();
    } else if (!IS_CTOR) {
      const safeInit = METHODS.find((m) => /^(get|read|list|check|inspect|status|snapshot)/i.test(m.name) && (m.requiredArgs || 0) === 0);
      if (safeInit) {
        Promise.resolve().then(async () => {
          try {
            const res = await target[safeInit.name]();
            runBadge.textContent = "Ready";
            runBadge.className = "badge ok";
            outputEl.textContent = "// Initial " + MOUNT + "." + safeInit.name + "()\\n" + safeFormat(res);
            refreshAttributes();
          } catch {}
        });
      }
    }
  }
}

initDemo();`,
    },
    matchedTransports: transport && transport !== "auto" && transport !== "pure-js" ? [transport] : [],
  };
}

function buildIdeDemoSystemPrompt({ apiStyle, schemas, specContext = null }) {
  const schemaBlocks =
    schemas.length > 0
      ? schemas
          .map(
            (t) =>
              `[${t.name} v${t.schemaVersion}] ${t.description || "(no description)"}\n${t.schemaText || "(no schema text)"}`,
          )
          .join("\n\n")
      : "(no host transports mounted — pure browser JavaScript only)";

  const styleRules =
    apiStyle === "spec"
      ? [
          'Selected API style: "spec".',
          '- Provide a valid <script type="text/spec" data-mount="navigator.<name>" data-transport="<transport>" data-format="webidl">...</script> block in "specHtml".',
          specContext?.mount
            ? `- IMPORTANT: Invoke the already-mounted WebIDL API at '${specContext.mount}' (transport '${specContext.transport || "auto"}') directly in "js". Include interactive buttons/inputs tailored to its WebIDL methods and attributes.`
            : '- Call the declared navigator.<name> capability from "js".',
        ]
      : [
          'Selected API style: "proxy".',
          '- Leave "specHtml" as an empty string "".',
          "- Invoke capabilities via the dynamic window.api.<namespace>.<method>(...) proxy (or window.network.dns.lookup(...) for DNS queries).",
        ];

  const specSection = specContext
    ? [
        "",
        "Target WebIDL Contract from IDL Studio:",
        `- Mount: ${specContext.mount || "navigator.customApi"}`,
        `- Transport: ${specContext.transport || "auto"}`,
        `- WebIDL:\n${String(specContext.idl || "").trim()}`,
        specContext.notes ? `- Notes: ${specContext.notes}` : "",
        specContext.sampleTest ? `- Sample Usage:\n${specContext.sampleTest}` : "",
      ].filter(Boolean)
    : [];

  return [
    "You generate a self-contained split-pane web mini-app demo for the Spec Runtime IDE.",
    "Strict Rules:",
    "1. Return ONLY a single valid JSON object with keys: id, title, description, apiStyle, specHtml, html, css, js. No markdown fences or extra prose.",
    '2. "id" must be a lowercase kebab-case slug matching /^[a-z0-9][a-z0-9-]{0,63}$/.',
    '3. "html", "css", "js", and "specHtml" must each be <= 65536 UTF-8 bytes.',
    "4. ZERO-innerHTML RULE: In js, NEVER use innerHTML, outerHTML, or insertAdjacentHTML. Build and update DOM exclusively with document.createElement, textContent, replaceChildren, appendChild, classList, dataset, and setAttribute.",
    "5. Use plain, direct technical copy in UI labels and descriptions.",
    "6. Wrap async capability calls in try/catch and display observable status and errors in the DOM.",
    ...styleRules,
    ...specSection,
    "",
    "Live Available Host Transports (including dynamically mounted host-* transports):",
    schemaBlocks,
  ].join("\n");
}

function parseJsonObjectFromModel(raw) {
  let cleaned = stripCodeFences(raw);
  const jsonFence = /^```(?:json)?\s*\n([\s\S]*?)\n```\s*$/i.exec(cleaned);
  if (jsonFence) cleaned = jsonFence[1].trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw makeCodedError(SyntaxError, "InvalidLlmJson", "Model response was not valid JSON");
  }
}

export async function generateIdeDemo({
  prompt = "",
  apiStyle = "proxy",
  specContext = null,
  router = null,
  llmOptions = {},
  env = process.env,
  onTextDelta = null,
  onReasoningDelta = null,
} = {}) {
  const hasSpecContext = Boolean(specContext && typeof specContext === "object" && (specContext.idl || specContext.mount));
  if (!hasSpecContext && (typeof prompt !== "string" || !prompt.trim())) {
    throw makeCodedError(TypeError, "InvalidPrompt", "generateIdeDemo requires a non-empty prompt string");
  }
  const effectiveApiStyle = hasSpecContext ? "spec" : apiStyle;
  const cleanPrompt =
    typeof prompt === "string" && prompt.trim()
      ? prompt.trim()
      : `Build an interactive demo web app exercising ${specContext.title || specContext.mount || "this WebIDL API"}.`;
  if (cleanPrompt.length > MAX_PROMPT_CHARS) {
    throw makeCodedError(
      RangeError,
      "PromptTooLong",
      `Prompt (${cleanPrompt.length} chars) exceeds ${MAX_PROMPT_CHARS} character limit`,
    );
  }
  if (!IDE_DEMO_API_STYLES.includes(effectiveApiStyle)) {
    throw makeCodedError(
      TypeError,
      "InvalidApiStyle",
      `apiStyle must be one of [${IDE_DEMO_API_STYLES.join(", ")}]`,
    );
  }

  const start = Date.now();
  const schemas = getLiveTransportSchemas(router);
  const availableTransports = schemas.map((s) => s.name);
  const hostTransports = availableTransports.filter((name) => name.startsWith("host-"));
  const providerInfo = resolveProvider(env, llmOptions);

  if (providerInfo.provider === "mock") {
    const generated = hasSpecContext
      ? buildIdlSpecDemo({ specContext, prompt: cleanPrompt })
      : generateMockIdeDemo({ prompt: cleanPrompt, apiStyle: effectiveApiStyle, schemas });
    const validated = validateIdeDemoInput({
      ...generated.demo,
      apiStyle: effectiveApiStyle,
    });
    return {
      demo: validated,
      provider: providerInfo.provider,
      model: providerInfo.model,
      googleApi: providerInfo.googleApi || null,
      attempts: 1,
      durationMs: Date.now() - start,
      availableTransports,
      hostTransports,
      matchedTransports: generated.matchedTransports,
    };
  }

  const model = createModelInstance(providerInfo, env);
  const instructions = buildIdeDemoSystemPrompt({
    apiStyle: effectiveApiStyle,
    schemas,
    specContext: hasSpecContext ? specContext : null,
  });
  const messages = [
    {
      role: "user",
      content: hasSpecContext
        ? `Build an interactive "${effectiveApiStyle}"-mode demo mini-app for the WebIDL API mounted at '${specContext.mount || "navigator.customApi"}':\n\n${cleanPrompt}`
        : `Build a "${effectiveApiStyle}"-mode Spec Runtime IDE mini-app for this request:\n\n${cleanPrompt}`,
    },
  ];

  const maxAttempts = 3;
  let lastError = null;
  const fallbackSpecHtml = hasSpecContext ? buildCanonicalSpecHtml(specContext) : "";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const raw = await streamModelText({
      model,
      instructions,
      messages,
      onReasoningDelta: onReasoningDelta || llmOptions.onReasoningDelta,
      onTextDelta: onTextDelta || llmOptions.onTextDelta,
    });

    try {
      const parsed = parseJsonObjectFromModel(raw);
      const validated = validateIdeDemoInput({
        ...parsed,
        apiStyle: hasSpecContext ? "spec" : (parsed?.apiStyle || effectiveApiStyle),
        specHtml: parsed?.specHtml || fallbackSpecHtml,
      });
      const matchedTransports = availableTransports.filter(
        (name) => validated.js.includes(name) || validated.specHtml.includes(name),
      );
      return {
        demo: validated,
        provider: providerInfo.provider,
        model: providerInfo.model,
        googleApi: providerInfo.googleApi || null,
        attempts: attempt,
        durationMs: Date.now() - start,
        availableTransports,
        hostTransports,
        matchedTransports,
      };
    } catch (err) {
      lastError = err;
      messages.push(
        { role: "assistant", content: raw },
        {
          role: "user",
          content: `Validation failed: ${err.message}. Fix the issue (ensure valid JSON, valid slug id, and ZERO forbidden DOM sinks) and return ONLY the JSON object.`,
        },
      );
    }
  }

  throw makeCodedError(
    Error,
    "IdeDemoGenerationFailed",
    `LLM IDE demo generation (${providerInfo.provider}/${providerInfo.model}) failed after ${maxAttempts} attempts: ${lastError?.message || "unknown error"}`,
  );
}
