// Pure data transforms for the Model Gap explorer on /stats/.
// Zero DOM dependencies so tests/stats-model-gap.test.mjs can verify the
// exact browser logic against both synthetic fixtures and /model-gap.json.

export const CADENCE_SHIFT_MILESTONE = 153;

export const ACRO = {
  css: "CSS",
  api: "API",
  apis: "APIs",
  html: "HTML",
  svg: "SVG",
  svg2: "SVG2",
  url: "URL",
  urls: "URLs",
  http: "HTTP",
  https: "HTTPS",
  ui: "UI",
  ux: "UX",
  pwa: "PWA",
  pwas: "PWAs",
  ai: "AI",
  ml: "ML",
  llm: "LLM",
  cpu: "CPU",
  gpu: "GPU",
  webgpu: "WebGPU",
  webgl: "WebGL",
  wasm: "WASM",
  webassembly: "WebAssembly",
  idl: "IDL",
  tls: "TLS",
  rws: "RWS",
  dom: "DOM",
  mcp: "MCP",
  json: "JSON",
  rtc: "RTC",
  webrtc: "WebRTC",
  webaudio: "WebAudio",
  webauthn: "WebAuthn",
  webxr: "WebXR",
  fedcm: "FedCM",
  idp: "IDP",
  idps: "IDPs",
  ime: "IME",
  mvp: "MVP",
  os: "OS",
  id: "ID",
  ids: "IDs",
  usb: "USB",
  webusb: "WebUSB",
  nfc: "NFC",
  hid: "HID",
  webhid: "WebHID",
  indexeddb: "IndexedDB",
  sqlite: "SQLite",
  opfs: "OPFS",
  av1: "AV1",
  hevc: "HEVC",
  hdr: "HDR",
  iamf: "IAMF",
  jxl: "JXL",
  coop: "COOP",
  csp: "CSP",
  cors: "CORS",
  srgb: "sRGB",
  oklch: "OKLCH",
  p3: "P3",
  cssom: "CSSOM",
  h1: "H1",
  lcp: "LCP",
  cls: "CLS",
  inp: "INP",
  aria: "ARIA",
  a11y: "a11y",
  bfcache: "bfcache",
  xslt: "XSLT",
  iwa: "IWA",
  iwas: "IWAs",
  tts: "TTS",
  rtl: "RTL",
  pdf: "PDF",
  tcp: "TCP",
  ip: "IP",
  tsf: "TSF",
  dpop: "DPoP",
};

export const FEATURE_CATEGORIES = [
  { id: "all", label: "All features", match: null },
  {
    id: "css",
    label: "CSS & layout",
    match: /\b(css|scroll|anchor|popover|view-transition|viewtransitions|font|color|grid|flex|multicol|margin|border|text-|corner-|shape-|ruby|caret|backdrop|pseudo|zoom|overscroll|focusgroup)\b/i,
  },
  {
    id: "gpu-media",
    label: "WebGPU & media",
    match: /\b(webgpu|webgl|canvas|webrtc|webaudio|webcodecs|webxr|video|audio|image|jxl|hevc|hdr|iamf|mediastream|mediarecorder|picture-in-picture|getdisplaymedia|getusermedia|audiocontext|audiopreferred)\b/i,
  },
  {
    id: "ai-speech",
    label: "Built-in AI & speech",
    match: /\b(prompt-api|summarizer|translator|language-detector|languagedetector|speech|llm|gemini|writingsuggestions)\b/i,
  },
  {
    id: "security",
    label: "Security & identity",
    match: /\b(csp|cors|fedcm|webauthn|credential|crypto|webcrypto|tls|x25519|ed25519|sanitizer|integrity|isolation|local-network|storage-access|cookie|opaque|permission|permissions|sandbox|trusted-types|coop)\b/i,
  },
  {
    id: "deprecations",
    label: "Deprecations & removals",
    match: /\b(deprecate|deprecation|remove|removal|restrict|restricting|stop-|disable-)\b/i,
  },
];

const FEATURE_CATEGORY_MAP = new Map(FEATURE_CATEGORIES.map((cat) => [cat.id, cat]));

const PREFERRED_FLAGSHIP_RE = /\b(opus|terra|sol|carbon|pro|4\.7|v3|m3|llama 4)\b/i;
const ESSAY_ANCHOR_MODELS = new Set(["GPT-6.1 Sol", "Claude Opus 4.8", "Gemini 3 Pro"]);

export function prettifyFeature(slug) {
  if (typeof slug !== "string" || !slug.trim()) return "";
  const parts = slug.trim().split("-").map((token) => ACRO[token.toLowerCase()] || token);
  const text = parts.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function parseIsoDate(raw) {
  if (typeof raw !== "string") return Number.NaN;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return Number.NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return Number.NaN;
  }
  return ms;
}

function flagshipScore(modelName) {
  return PREFERRED_FLAGSHIP_RE.test(modelName) ? 1 : 0;
}

function compareByFreshness(a, b) {
  if (b.cutoffMs !== a.cutoffMs) return b.cutoffMs - a.cutoffMs;
  const scoreDiff = flagshipScore(b.model) - flagshipScore(a.model);
  if (scoreDiff !== 0) return scoreDiff;
  return a.model.localeCompare(b.model);
}

export function computeModelGaps(doc) {
  if (!doc || !Array.isArray(doc.models) || !Array.isArray(doc.chromeMilestones)) {
    throw new Error("model-gap document requires models and chromeMilestones arrays");
  }

  const parsedMilestones = doc.chromeMilestones
    .map((entry) => {
      const dateMs = parseIsoDate(entry.date);
      if (!Number.isFinite(dateMs)) return null;
      return {
        m: Number(entry.m),
        date: entry.date,
        dateMs,
        features: Array.isArray(entry.features) ? [...entry.features] : [],
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.dateMs - b.dateMs);

  const updatedMs = parseIsoDate(doc.updated);
  const latestMsDate = parsedMilestones.length ? parsedMilestones[parsedMilestones.length - 1].dateMs : Number.NaN;
  let referenceMs = updatedMs;
  let referenceDate = doc.updated;
  if (!Number.isFinite(referenceMs)) {
    referenceMs = latestMsDate;
    referenceDate = parsedMilestones.length ? parsedMilestones[parsedMilestones.length - 1].date : "";
  }
  if (!Number.isFinite(referenceMs)) {
    throw new Error("model-gap document has no valid reference date");
  }

  const milestones = parsedMilestones.filter((ms) => ms.dateMs <= referenceMs);
  const latestMilestone = milestones[milestones.length - 1] || null;
  const shiftMilestone = milestones.find((ms) => ms.m === CADENCE_SHIFT_MILESTONE) || null;

  const models = doc.models
    .map((mdl) => {
      const cutoffMs = parseIsoDate(mdl.cutoff);
      if (!Number.isFinite(cutoffMs)) return null;
      const missedMilestones = milestones.filter((ms) => ms.dateMs > cutoffMs && ms.dateMs <= referenceMs);
      const missedReleases = missedMilestones.length;
      const missedFeatures = missedMilestones.reduce((acc, ms) => acc + ms.features.length, 0);
      const daysSinceCutoff = Math.max(0, Math.round((referenceMs - cutoffMs) / 86400000));
      return {
        vendor: String(mdl.vendor || "Other"),
        model: String(mdl.model || ""),
        cutoff: mdl.cutoff,
        cutoffMs,
        cutoffLabel: String(mdl.cutoffLabel || mdl.cutoff),
        card: typeof mdl.card === "string" ? mdl.card : "",
        missedMilestones,
        missedReleases,
        missedFeatures,
        daysSinceCutoff,
        isFlagship: ESSAY_ANCHOR_MODELS.has(mdl.model),
      };
    })
    .filter(Boolean);

  const byVendor = new Map();
  for (const mdl of models) {
    if (!byVendor.has(mdl.vendor)) byVendor.set(mdl.vendor, []);
    byVendor.get(mdl.vendor).push(mdl);
  }
  const latestByVendor = [];
  for (const list of byVendor.values()) {
    list.sort(compareByFreshness);
    if (list.length) {
      list[0].isFlagship = true;
      latestByVendor.push(list[0]);
    }
  }

  const vendors = [...byVendor.keys()];
  const byFreshest = [...models].sort((a, b) =>
    a.missedReleases - b.missedReleases || a.missedFeatures - b.missedFeatures || a.model.localeCompare(b.model),
  );
  const byStalest = [...models].sort((a, b) =>
    b.missedReleases - a.missedReleases || b.missedFeatures - a.missedFeatures || a.model.localeCompare(b.model),
  );
  const current2026 = latestByVendor.filter((m) => m.cutoff >= "2026-01-01");
  const flagshipPool = current2026.length ? current2026 : latestByVendor;

  return {
    updated: doc.updated || referenceDate,
    referenceDate,
    referenceMs,
    currentChrome: latestMilestone
      ? { m: latestMilestone.m, date: latestMilestone.date, featureCount: latestMilestone.features.length }
      : null,
    cadenceShiftDate: shiftMilestone ? shiftMilestone.date : null,
    cadenceShiftDateMs: shiftMilestone ? shiftMilestone.dateMs : null,
    milestones,
    models,
    summary: {
      totalModels: models.length,
      flagshipCount: models.filter((m) => m.isFlagship).length,
      vendors,
      freshestModel: byFreshest[0] || null,
      oldestModel: byStalest[0] || null,
      flagshipRange: flagshipPool.length
        ? {
            minReleases: Math.min(...flagshipPool.map((m) => m.missedReleases)),
            maxReleases: Math.max(...flagshipPool.map((m) => m.missedReleases)),
            minFeatures: Math.min(...flagshipPool.map((m) => m.missedFeatures)),
            maxFeatures: Math.max(...flagshipPool.map((m) => m.missedFeatures)),
          }
        : null,
    },
  };
}

export function filterModels(models, { scope = "flagships", vendor = "all", sort = "vendor" } = {}) {
  let out = models.filter((m) => {
    if (scope === "flagships" && !m.isFlagship) return false;
    if (vendor !== "all" && m.vendor !== vendor) return false;
    return true;
  });

  if (sort === "freshest") {
    out = [...out].sort((a, b) =>
      a.missedReleases - b.missedReleases ||
      a.missedFeatures - b.missedFeatures ||
      b.cutoffMs - a.cutoffMs ||
      a.model.localeCompare(b.model),
    );
  } else if (sort === "stalest") {
    out = [...out].sort((a, b) =>
      b.missedReleases - a.missedReleases ||
      b.missedFeatures - a.missedFeatures ||
      a.cutoffMs - b.cutoffMs ||
      a.model.localeCompare(b.model),
    );
  } else {
    // Keep vendor groups together; order vendors by their newest model's cutoff desc.
    const vendorNewest = new Map();
    for (const m of out) {
      const cur = vendorNewest.get(m.vendor);
      if (cur == null || m.cutoffMs > cur) vendorNewest.set(m.vendor, m.cutoffMs);
    }
    out = [...out].sort((a, b) => {
      if (a.vendor !== b.vendor) {
        const diff = (vendorNewest.get(b.vendor) || 0) - (vendorNewest.get(a.vendor) || 0);
        return diff !== 0 ? diff : a.vendor.localeCompare(b.vendor);
      }
      return compareByFreshness(a, b);
    });
  }
  return out;
}

export function filterMissedFeatures(missedMilestones, { query = "", category = "all" } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const cat = FEATURE_CATEGORY_MAP.get(category) || FEATURE_CATEGORY_MAP.get("all");
  const hasFilter = Boolean(q) || (cat && cat.id !== "all");
  const reversed = [...(missedMilestones || [])].sort((a, b) => b.dateMs - a.dateMs);

  let totalAllFeatures = 0;
  let totalMatches = 0;
  const releases = [];

  for (const ms of reversed) {
    const rawFeatures = Array.isArray(ms.features) ? ms.features : [];
    totalAllFeatures += rawFeatures.length;
    const matched = [];
    for (const slug of rawFeatures) {
      if (cat && cat.match && !cat.match.test(slug)) continue;
      const pretty = prettifyFeature(slug);
      if (q && !slug.toLowerCase().includes(q) && !pretty.toLowerCase().includes(q)) continue;
      matched.push({ slug, label: pretty });
    }
    if (!hasFilter || matched.length > 0) {
      totalMatches += matched.length;
      releases.push({
        m: ms.m,
        date: ms.date,
        dateMs: ms.dateMs,
        totalCount: rawFeatures.length,
        features: matched,
      });
    }
  }

  return {
    releases,
    totalMatches,
    totalAllFeatures,
    filtered: hasFilter,
  };
}
