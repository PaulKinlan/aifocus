// /admin/corpus/: upload, paste, pull, and manage external grounding context
// stored in the CORPUS_BUCKET R2 bucket (indexed by aifocus-corpus AI Search).
// Pure DOM construction, zero inline handlers — strict CSP 'self' compatible.

const SOURCES = [
  "docs",
  "paul-kinlan-me",
  "bluesky",
  "x",
  "aifocus-labs",
  "aifocus-stats",
  "aifocus-browser-changes",
];

const container = document.querySelector("#mod-corpus");
const statusEl = document.querySelector("#mod-status");
const countEl = document.querySelector('[data-count="corpus"]');

let activeFilter = "";
let state = {
  bucketBound: false,
  instance: null,
  countsBySource: {
    docs: 0,
    "paul-kinlan-me": 0,
    bluesky: 0,
    x: 0,
    "aifocus-labs": 0,
    "aifocus-stats": 0,
    "aifocus-browser-changes": 0,
  },
  total: 0,
  objects: [],
};

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "text") node.textContent = String(v);
    else if (k === "className") node.className = String(v);
    else if (k === "disabled") node.disabled = Boolean(v);
    else if (k === "multiple") node.multiple = Boolean(v);
    else if (k === "required") node.required = Boolean(v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(0, 16).replace("T", " ") + "Z";
}

function setStatus(msg, isError = false) {
  if (statusEl) statusEl.textContent = msg;
  const feedback = container?.querySelector("#corpus-feedback");
  if (feedback) {
    feedback.textContent = msg;
    feedback.className = isError ? "bsky-error" : "bsky-note";
  }
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    credentials: "same-origin",
    ...options,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function parseXArchiveClient(rawJs, handle) {
  const cleanHandle = String(handle || "").trim().replace(/^@/, "");
  const jsonText = String(rawJs || "")
    .trim()
    .replace(/^\s*window\.YTD\.tweets\.part\d+\s*=\s*/i, "");
  const entries = JSON.parse(jsonText);
  if (!Array.isArray(entries)) {
    throw new Error("Expected a tweet array in tweets.js");
  }
  const groups = new Map();
  for (const entry of entries) {
    const tweet = entry?.tweet || entry;
    const text = String(tweet?.full_text ?? tweet?.text ?? "").trim();
    if (!text || /^RT\s+@/i.test(text)) continue;
    const id = String(tweet?.id_str ?? tweet?.id ?? "").trim();
    const createdAt = String(tweet?.created_at ?? "").trim();
    const d = new Date(createdAt);
    const month = Number.isNaN(d.getTime())
      ? "unknown"
      : `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const url = cleanHandle && id ? `https://x.com/${cleanHandle}/status/${id}` : "";
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push({ createdAt, url, text });
  }
  const digests = [];
  for (const [month, tweets] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    tweets.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    const lines = [`# X posts — @${cleanHandle || "archive"} (${month})`, ""];
    for (const t of tweets) {
      lines.push(`## ${t.createdAt}${t.url ? ` — ${t.url}` : ""}`);
      lines.push("", t.text, "");
    }
    digests.push({ month, markdown: lines.join("\n") });
  }
  return digests;
}

function makeSourceSelect(id, defaultVal = "docs") {
  const select = el("select", { id, className: "bsky-select" },
    SOURCES.map((s) => el("option", { value: s, text: s })),
  );
  select.value = defaultVal;
  return select;
}

function renderList(listEl) {
  listEl.replaceChildren();
  const visible = activeFilter
    ? state.objects.filter((o) => o.source === activeFilter)
    : state.objects;

  if (!state.bucketBound) {
    listEl.append(
      el("li", { className: "bsky-note", text: "CORPUS_BUCKET R2 binding is not attached yet." }),
    );
    return;
  }
  if (visible.length === 0) {
    listEl.append(
      el("li", { className: "bsky-note", text: "No documents stored for this filter yet." }),
    );
    return;
  }

  for (const obj of visible) {
    const delBtn = el("button", { type: "button", text: "Delete" });
    delBtn.addEventListener("click", async () => {
      delBtn.disabled = true;
      try {
        await apiJson("/api/admin/corpus", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: obj.key }),
        });
        setStatus(`Deleted ${obj.key}`);
        await loadCorpus();
      } catch (err) {
        setStatus(`Delete failed: ${err.message}`, true);
        delBtn.disabled = false;
      }
    });

    listEl.append(
      el("li", { className: "bsky-thread-item" }, [
        el("div", { className: "bsky-row" }, [
          el("span", { className: "bsky-badge", text: obj.source }),
          el("code", { text: obj.key }),
          el("span", { className: "bsky-note", text: formatBytes(obj.size) }),
          obj.uploaded ? el("span", { className: "bsky-note", text: formatDate(obj.uploaded) }) : null,
          delBtn,
        ]),
      ]),
    );
  }
}

function renderStats(statsEl) {
  statsEl.replaceChildren(
    el("div", { className: "bsky-stat" }, [
      el("strong", { text: "R2 Bucket" }),
      el("span", { text: state.bucketBound ? "aifocus-corpus (connected)" : "Not bound" }),
    ]),
    el("div", { className: "bsky-stat" }, [
      el("strong", { text: "AI Search Instance" }),
      el("span", { text: state.instance || "R2 fallback only" }),
    ]),
    el("div", { className: "bsky-stat" }, [
      el("strong", { text: "Total Objects" }),
      el("span", { text: String(state.total) }),
    ]),
    ...SOURCES.map((s) =>
      el("div", { className: "bsky-stat" }, [
        el("strong", { text: s }),
        el("span", { text: String(state.countsBySource?.[s] ?? 0) }),
      ]),
    ),
  );
}

function mountUi() {
  if (!container) return;

  const feedback = el("p", { id: "corpus-feedback", className: "bsky-note", role: "status", "aria-live": "polite" });
  const statsGrid = el("div", { className: "bsky-grid", id: "corpus-stats" });

  // 1. Multi-file upload form
  const fileSource = makeSourceSelect("corpus-file-source", "docs");
  const fileInput = el("input", {
    id: "corpus-file-input",
    type: "file",
    multiple: true,
    accept: ".md,.txt,.pdf,.json,.csv",
  });
  const fileSubmit = el("button", { type: "submit", className: "bsky-primary", text: "Upload files" });
  const fileForm = el("form", { className: "bsky-col" }, [
    el("div", { className: "bsky-row" }, [
      el("label", { for: "corpus-file-source", text: "Source folder" }),
      fileSource,
    ]),
    el("label", { for: "corpus-file-input", text: "Files (.md, .txt, .pdf, .json, .csv — max 5 MiB each)" }),
    fileInput,
    el("div", { className: "bsky-row" }, [fileSubmit]),
  ]);
  fileForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const files = [...(fileInput.files || [])];
    if (files.length === 0) {
      setStatus("Select one or more files first.", true);
      return;
    }
    fileSubmit.disabled = true;
    try {
      let ok = 0;
      for (const file of files) {
        setStatus(`Uploading ${file.name} (${ok + 1}/${files.length})…`);
        const fd = new FormData();
        fd.append("source", fileSource.value);
        fd.append("file", file);
        await apiJson("/api/admin/corpus", { method: "POST", body: fd });
        ok += 1;
      }
      fileInput.value = "";
      setStatus(`Uploaded ${ok} file(s) to ${fileSource.value}/.`);
      await loadCorpus();
    } catch (err) {
      setStatus(`Upload failed: ${err.message}`, true);
    } finally {
      fileSubmit.disabled = false;
    }
  });

  // 2. Quick Markdown note form
  const noteSource = makeSourceSelect("corpus-note-source", "docs");
  const noteTitle = el("input", {
    id: "corpus-note-title",
    type: "text",
    className: "bsky-input",
    placeholder: "e.g. Current projects & focus areas",
    required: true,
  });
  const noteContent = el("textarea", {
    id: "corpus-note-content",
    rows: "6",
    className: "bsky-textarea",
    placeholder: "Paste public notes, talk outlines, or reference facts in Markdown…",
    required: true,
  });
  const noteSubmit = el("button", { type: "submit", className: "bsky-primary", text: "Save note to R2" });
  const noteForm = el("form", { className: "bsky-col" }, [
    el("div", { className: "bsky-row" }, [
      el("label", { for: "corpus-note-source", text: "Source folder" }),
      noteSource,
    ]),
    el("label", { for: "corpus-note-title", text: "Title" }),
    noteTitle,
    el("label", { for: "corpus-note-content", text: "Markdown content" }),
    noteContent,
    el("div", { className: "bsky-row" }, [noteSubmit]),
  ]);
  noteForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    noteSubmit.disabled = true;
    try {
      const res = await apiJson("/api/admin/corpus", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: noteSource.value,
          title: noteTitle.value,
          content: noteContent.value,
        }),
      });
      noteTitle.value = "";
      noteContent.value = "";
      setStatus(`Saved ${res.key} (${formatBytes(res.size)}).`);
      await loadCorpus();
    } catch (err) {
      setStatus(`Save failed: ${err.message}`, true);
    } finally {
      noteSubmit.disabled = false;
    }
  });

  // 3. Auto-pull cards
  const sectionsBtn = el("button", {
    type: "button",
    className: "bsky-primary",
    text: "Pull /labs, /stats & /browser-changes",
  });
  sectionsBtn.addEventListener("click", async () => {
    sectionsBtn.disabled = true;
    try {
      let offset = 0;
      let totalSynced = 0;
      while (true) {
        const res = await apiJson("/api/admin/corpus/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source: "aifocus-sections",
            offset,
            batchSize: 20,
          }),
        });
        totalSynced += res.synced || 0;
        const total = res.total ?? totalSynced;
        setStatus(`Syncing aifoc.us sections (${Math.min(offset + 20, total)}/${total})…`);
        if (res.nextOffset === null || res.nextOffset === undefined) break;
        offset = res.nextOffset;
      }
      setStatus(`Synced ${totalSynced} aifoc.us section document(s) (/labs, /stats, /browser-changes).`);
      await loadCorpus();
    } catch (err) {
      setStatus(`aifoc.us sections sync failed: ${err.message}`, true);
    } finally {
      sectionsBtn.disabled = false;
    }
  });

  const pkmSince = el("input", {
    id: "corpus-pkm-since",
    type: "date",
    value: "2009-01-01",
    className: "bsky-input",
  });
  const pkmBtn = el("button", { type: "button", className: "bsky-primary", text: "Pull paul.kinlan.me" });
  pkmBtn.addEventListener("click", async () => {
    pkmBtn.disabled = true;
    const since = pkmSince.value || "2009-01-01";
    try {
      let offset = 0;
      let totalSynced = 0;
      while (true) {
        const res = await apiJson("/api/admin/corpus/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source: "paul-kinlan-me",
            mode: "sitemap",
            since,
            offset,
            batchSize: 20,
          }),
        });
        totalSynced += res.synced || 0;
        const total = res.total ?? totalSynced;
        setStatus(`Pulling paul.kinlan.me (${Math.min(offset + 20, total)}/${total})…`);
        if (res.nextOffset === null || res.nextOffset === undefined) break;
        offset = res.nextOffset;
      }
      setStatus(`Synced ${totalSynced} post(s) from paul.kinlan.me since ${since}.`);
      await loadCorpus();
    } catch (err) {
      setStatus(`paul.kinlan.me sync failed: ${err.message}`, true);
    } finally {
      pkmBtn.disabled = false;
    }
  });

  const bskyHandle = el("input", {
    id: "corpus-bsky-handle",
    type: "text",
    className: "bsky-input",
    value: "paul.kinlan.me",
  });
  const bskyPages = el("input", {
    id: "corpus-bsky-pages",
    type: "number",
    min: "1",
    max: "10",
    value: "5",
    className: "bsky-input",
  });
  const bskyBtn = el("button", { type: "button", className: "bsky-primary", text: "Pull Bluesky" });
  bskyBtn.addEventListener("click", async () => {
    bskyBtn.disabled = true;
    try {
      let cursor = "";
      let batch = 0;
      let totalDigests = 0;
      const maxBatches = 10;
      while (batch < maxBatches) {
        batch += 1;
        setStatus(`Pulling Bluesky batch ${batch} for @${bskyHandle.value}…`);
        const res = await apiJson("/api/admin/corpus/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source: "bluesky",
            handle: bskyHandle.value,
            maxPages: Number(bskyPages.value) || 5,
            cursor: cursor || undefined,
          }),
        });
        totalDigests += res.synced || 0;
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
      }
      setStatus(`Synced Bluesky across ${batch} batch(es) (${totalDigests} monthly digest update(s)).`);
      await loadCorpus();
    } catch (err) {
      setStatus(`Bluesky sync failed: ${err.message}`, true);
    } finally {
      bskyBtn.disabled = false;
    }
  });

  const urlInput = el("input", {
    id: "corpus-pull-url",
    type: "url",
    className: "bsky-input",
    placeholder: "https://example.com/essay",
  });
  const urlTitle = el("input", {
    id: "corpus-pull-title",
    type: "text",
    className: "bsky-input",
    placeholder: "Optional title override",
  });
  const urlBtn = el("button", { type: "button", className: "bsky-primary", text: "Pull URL" });
  urlBtn.addEventListener("click", async () => {
    if (!urlInput.value.trim()) {
      setStatus("Enter a public https:// URL first.", true);
      return;
    }
    urlBtn.disabled = true;
    setStatus(`Fetching ${urlInput.value.trim()}…`);
    try {
      const res = await apiJson("/api/admin/corpus/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "url",
          url: urlInput.value.trim(),
          title: urlTitle.value.trim(),
        }),
      });
      urlInput.value = "";
      urlTitle.value = "";
      setStatus(`Saved ${res.key} (${formatBytes(res.size)}).`);
      await loadCorpus();
    } catch (err) {
      setStatus(`URL pull failed: ${err.message}`, true);
    } finally {
      urlBtn.disabled = false;
    }
  });

  const xHandle = el("input", {
    id: "corpus-x-handle",
    type: "text",
    className: "bsky-input",
    value: "PaulKinlan",
  });
  const xFile = el("input", {
    id: "corpus-x-file",
    type: "file",
    accept: ".js,.json",
  });
  const xBtn = el("button", { type: "button", className: "bsky-primary", text: "Import tweets.js" });
  xBtn.addEventListener("click", async () => {
    const file = xFile.files?.[0];
    if (!file) {
      setStatus("Choose your X tweets.js archive file first.", true);
      return;
    }
    xBtn.disabled = true;
    try {
      setStatus("Parsing tweets.js in browser…");
      const raw = await file.text();
      const digests = parseXArchiveClient(raw, xHandle.value);
      for (let i = 0; i < digests.length; i++) {
        setStatus(`Uploading x/${digests[i].month}.md (${i + 1}/${digests.length})…`);
        await apiJson("/api/admin/corpus/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source: "x-digest",
            handle: xHandle.value,
            month: digests[i].month,
            markdown: digests[i].markdown,
          }),
        });
      }
      xFile.value = "";
      setStatus(`Imported ${digests.length} monthly X digest(s).`);
      await loadCorpus();
    } catch (err) {
      setStatus(`X import failed: ${err.message}`, true);
    } finally {
      xBtn.disabled = false;
    }
  });

  // 4. Filter tabs + stored object list
  const listEl = el("ul", { className: "mod-list", id: "corpus-list" });
  const tabsEl = el("div", { className: "bsky-filter-tabs", role: "group", "aria-label": "Filter corpus by source" });
  const tabDefs = [["", "All"], ...SOURCES.map((s) => [s, s])];
  for (const [val, label] of tabDefs) {
    const btn = el("button", {
      type: "button",
      text: label,
      "aria-pressed": val === activeFilter ? "true" : "false",
    });
    btn.addEventListener("click", () => {
      activeFilter = val;
      for (const b of tabsEl.querySelectorAll("button")) {
        b.setAttribute("aria-pressed", b === btn ? "true" : "false");
      }
      renderList(listEl);
    });
    tabsEl.append(btn);
  }

  container.replaceChildren(
    el("p", {
      className: "bsky-note",
      text: "Upload or pull strictly public context into the aifocus-corpus R2 bucket. Newly added docs are searchable immediately via R2 fallback and indexed semantically by AI Search.",
    }),
    feedback,
    statsGrid,
    el("div", { className: "bsky-section" }, [
      el("h2", { text: "Upload or paste context" }),
      el("div", { className: "bsky-cards" }, [
        el("div", { className: "bsky-card" }, [el("h3", { text: "Upload files" }), fileForm]),
        el("div", { className: "bsky-card" }, [el("h3", { text: "Quick Markdown note" }), noteForm]),
      ]),
    ]),
    el("div", { className: "bsky-section" }, [
      el("h2", { text: "Pull external sources" }),
      el("div", { className: "bsky-cards" }, [
        el("div", { className: "bsky-card bsky-col" }, [
          el("h3", { text: "aifoc.us sections" }),
          el("p", {
            className: "bsky-note",
            text: "Sync built /labs/, /stats/ reports + live series summary, and /browser-changes/ weekly digests + topics from site assets.",
          }),
          sectionsBtn,
        ]),
        el("div", { className: "bsky-card bsky-col" }, [
          el("h3", { text: "paul.kinlan.me" }),
          el("label", { for: "corpus-pkm-since", text: "Since date (sitemap)" }),
          pkmSince,
          pkmBtn,
        ]),
        el("div", { className: "bsky-card bsky-col" }, [
          el("h3", { text: "Bluesky" }),
          el("label", { for: "corpus-bsky-handle", text: "Handle" }),
          bskyHandle,
          el("label", { for: "corpus-bsky-pages", text: "Pages (100 posts/page)" }),
          bskyPages,
          bskyBtn,
        ]),
        el("div", { className: "bsky-card bsky-col" }, [
          el("h3", { text: "Public URL" }),
          el("label", { for: "corpus-pull-url", text: "HTTPS URL" }),
          urlInput,
          el("label", { for: "corpus-pull-title", text: "Title (optional)" }),
          urlTitle,
          urlBtn,
        ]),
        el("div", { className: "bsky-card bsky-col" }, [
          el("h3", { text: "X Archive (tweets.js)" }),
          el("label", { for: "corpus-x-handle", text: "Handle" }),
          xHandle,
          el("label", { for: "corpus-x-file", text: "tweets.js (parsed locally in browser)" }),
          xFile,
          xBtn,
        ]),
      ]),
    ]),
    el("div", { className: "bsky-section" }, [
      el("h2", { text: "Stored documents" }),
      tabsEl,
      listEl,
    ]),
  );
}

async function loadCorpus() {
  const data = await apiJson("/api/admin/corpus");
  state = data;
  if (countEl) countEl.textContent = data.total > 0 ? String(data.total) : "";
  const statsEl = container?.querySelector("#corpus-stats");
  const listEl = container?.querySelector("#corpus-list");
  if (statsEl) renderStats(statsEl);
  if (listEl) renderList(listEl);
  if (statusEl) {
    statusEl.textContent = data.bucketBound
      ? `${data.total} object(s) in aifocus-corpus`
      : "R2 bucket not bound";
  }
}

mountUi();
loadCorpus().catch((err) => {
  setStatus(
    err.status === 403
      ? "Not authorized. /admin/ and /api/admin/ must be behind Cloudflare Access."
      : `Could not load corpus: ${err.message}`,
    true,
  );
});
