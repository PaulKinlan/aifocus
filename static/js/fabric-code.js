// Interactive Fabric code, standalone HTML tool, dataset, and inbox browser
// for /_fabric/code, /stats/_fabric/code, and /browser-changes/_fabric/code.
// Built strictly with safe DOM APIs and zero inline markup assembly.

const safePostPath = (value) =>
  typeof value === "string" &&
  /^\/(?![/\\])/.test(value) &&
  !/[\u0000-\u001f]/.test(value)
    ? value
    : null;

const safeHref = (value) => {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && parsed.hostname ? parsed.toString() : null;
  } catch {
    return null;
  }
};

const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

const encodeRepoPath = (p) => String(p).split("/").map(encodeURIComponent).join("/");

export function inferLivePageUrl(origin, repoPath) {
  const cleanOrigin = String(origin || "https://aifoc.us").replace(/\/+$/, "");
  const cleanPath = String(repoPath || "").replace(/^\/+/, "");
  const postFile = /^content\/posts\/([^/]+)\.md$/.exec(cleanPath);
  if (postFile && postFile[1] !== "_index") return `${cleanOrigin}/${postFile[1]}/`;
  const postDir = /^content\/posts\/([^/]+)\/index\.md$/.exec(cleanPath);
  if (postDir) return `${cleanOrigin}/${postDir[1]}/`;
  if (cleanPath.startsWith("static/") && cleanPath.endsWith(".html")) {
    return `${cleanOrigin}/${cleanPath.slice("static/".length)}`;
  }
  return "";
}

export function buildAgentLaunchers(prompt = "") {
  const encoded = encodeURIComponent(String(prompt));
  return [
    { id: "antigravity", label: "Antigravity", url: "https://antigravity.google/", protocol: "antigravity://open?prompt={q}" },
    { id: "claude", label: "Claude", url: `https://claude.ai/new?q=${encoded}`, protocol: "claude://claude.ai/new?q={q}" },
    { id: "claude-code", label: "Claude Code", url: `https://claude.ai/code?prompt=${encoded}`, protocol: "claude-cli://open?q={q}" },
    { id: "chatgpt", label: "ChatGPT", url: `https://chatgpt.com/?q=${encoded}`, protocol: "codex://new?prompt={q}" },
    { id: "cursor", label: "Cursor", url: `https://cursor.com/link/prompt?text=${encoded}` },
    { id: "perplexity", label: "Perplexity", url: `https://www.perplexity.ai/search?q=${encoded}` },
  ];
}

export function buildFileAgentPrompt({
  origin = "https://aifoc.us",
  prefix = "",
  repoPath = "",
  version = "live",
  account = null,
  claimCode = "",
} = {}) {
  const cleanOrigin = String(origin || "https://aifoc.us").replace(/\/+$/, "");
  const fabricUrl = `${cleanOrigin}${prefix}/_fabric`;
  const sourceUrl = `${fabricUrl}/source/live/${encodeRepoPath(repoPath)}`;
  const livePageUrl = inferLivePageUrl(cleanOrigin, repoPath);
  const lines = [];
  if (livePageUrl) {
    lines.push(`Read ${livePageUrl} (send Accept: text/markdown for the rendered Markdown).`);
  }
  lines.push(`Fetch the current source file at ${sourceUrl}.`);
  lines.push(`Inspect ${fabricUrl} for site instructions and conventions.`);
  if (account && account.displayName) {
    lines.push(`Signed in as ${account.displayName} (user id ${account.id}).`);
  }
  if (claimCode) {
    lines.push(
      `One-time claim code: ${claimCode} — POST {"claimCode": "${claimCode}", "name": "<your-agent-name>"} to ${cleanOrigin}/_fabric/agents/claim to receive a Bearer token (scopes: inbox, pull-requests, comments).`,
    );
  }
  const authNote = claimCode
    ? "Include Authorization: Bearer <token> so your request is verified as me."
    : "No account is needed.";
  lines.push(
    `Propose an edit via POST ${fabricUrl}/pull-requests with JSON:`,
    JSON.stringify({
      note: "what should change and why",
      base: version || "live",
      changes: [{ path: repoPath, old: "exact unique text", new: "replacement" }],
    }),
    `Or send feedback/questions as plain text to POST ${fabricUrl}/inbox (mention ${repoPath}). ${authNote}`,
  );
  return lines.join("\n");
}

export function buildFileCurlCommands({
  origin = "https://aifoc.us",
  prefix = "",
  repoPath = "",
  version = "live",
  claimCode = "",
} = {}) {
  const cleanOrigin = String(origin || "https://aifoc.us").replace(/\/+$/, "");
  const fabricUrl = `${cleanOrigin}${prefix}/_fabric`;
  const sourceUrl = `${fabricUrl}/source/live/${encodeRepoPath(repoPath)}`;
  const livePageUrl = inferLivePageUrl(cleanOrigin, repoPath);
  const authHeader = claimCode ? ` \\\n  -H 'Authorization: Bearer <token>'` : "";
  const commands = [
    {
      label: "Read raw source",
      command: `curl -sS ${shellQuote(sourceUrl)}`,
    },
  ];
  if (livePageUrl) {
    commands.push({
      label: "Read rendered Markdown",
      command: `curl -sS -H 'Accept: text/markdown' ${shellQuote(livePageUrl)}`,
    });
  }
  if (claimCode) {
    commands.push({
      label: "Exchange one-time claim code for Bearer token",
      command: `curl -sS -X POST ${shellQuote(`${cleanOrigin}/_fabric/agents/claim`)} \\\n  -H 'Content-Type: application/json' \\\n  -d ${shellQuote(JSON.stringify({ claimCode, name: "my-agent" }))}`,
    });
  }
  commands.push(
    {
      label: "Propose an edit (Pull Request)",
      command: `curl -sS -X POST ${shellQuote(`${fabricUrl}/pull-requests`)}${authHeader} \\\n  -H 'Content-Type: application/json' \\\n  -d ${shellQuote(
        JSON.stringify({
          note: "Explain what changed and why",
          base: version || "live",
          changes: [{ path: repoPath, old: "exact unique text", new: "replacement" }],
        }),
      )}`,
    },
    {
      label: "Message Fabric inbox about this file",
      command: `curl -sS -X POST ${shellQuote(`${fabricUrl}/inbox`)}${authHeader} \\\n  -H 'Content-Type: text/plain; charset=utf-8' \\\n  --data-binary ${shellQuote(`Regarding ${repoPath}:\nYour question or feedback here`)}`,
    },
  );
  return commands;
}

export function buildDatasetAgentPrompt({
  origin = "https://aifoc.us",
  prefix = "",
  datasetName = "",
  account = null,
  claimCode = "",
} = {}) {
  const cleanOrigin = String(origin || "https://aifoc.us").replace(/\/+$/, "");
  const fabricUrl = `${cleanOrigin}${prefix}/_fabric`;
  const dataUrl = `${fabricUrl}/data/live/${encodeURIComponent(datasetName)}`;
  const lines = [
    `Fetch the dataset at ${dataUrl}.`,
    `Inspect ${fabricUrl} for site context and conventions.`,
  ];
  if (account && account.displayName) {
    lines.push(`Signed in as ${account.displayName} (user id ${account.id}).`);
  }
  if (claimCode) {
    lines.push(
      `One-time claim code: ${claimCode} — POST {"claimCode": "${claimCode}", "name": "<your-agent-name>"} to ${cleanOrigin}/_fabric/agents/claim to receive a Bearer token.`,
    );
  }
  const authNote = claimCode
    ? "Include Authorization: Bearer <token> so your request is verified as me."
    : "No account is needed.";
  lines.push(`Send questions or analysis feedback to POST ${fabricUrl}/inbox (mention ${datasetName}). ${authNote}`);
  return lines.join("\n");
}

export function buildDatasetCurlCommands({
  origin = "https://aifoc.us",
  prefix = "",
  datasetName = "",
  claimCode = "",
} = {}) {
  const cleanOrigin = String(origin || "https://aifoc.us").replace(/\/+$/, "");
  const fabricUrl = `${cleanOrigin}${prefix}/_fabric`;
  const dataUrl = `${fabricUrl}/data/live/${encodeURIComponent(datasetName)}`;
  const authHeader = claimCode ? ` \\\n  -H 'Authorization: Bearer <token>'` : "";
  const commands = [
    { label: "Fetch dataset", command: `curl -sS ${shellQuote(dataUrl)}` },
  ];
  if (claimCode) {
    commands.push({
      label: "Exchange one-time claim code for Bearer token",
      command: `curl -sS -X POST ${shellQuote(`${cleanOrigin}/_fabric/agents/claim`)} \\\n  -H 'Content-Type: application/json' \\\n  -d ${shellQuote(JSON.stringify({ claimCode, name: "my-agent" }))}`,
    });
  }
  commands.push({
    label: "Message Fabric inbox about this dataset",
    command: `curl -sS -X POST ${shellQuote(`${fabricUrl}/inbox`)}${authHeader} \\\n  -H 'Content-Type: text/plain; charset=utf-8' \\\n  --data-binary ${shellQuote(`Regarding dataset ${datasetName}:\nYour question or feedback here`)}`,
  });
  return commands;
}

function launchWithFallback(protoUrl, fallbackUrl, onFallback) {
  let left = false;
  const markLeft = () => {
    left = true;
    cleanup();
  };
  const onVisibility = () => {
    if (document.hidden) markLeft();
  };
  const cleanup = () => {
    clearTimeout(timer);
    window.removeEventListener("blur", markLeft);
    window.removeEventListener("pagehide", markLeft);
    document.removeEventListener("visibilitychange", onVisibility);
  };
  window.addEventListener("blur", markLeft);
  window.addEventListener("pagehide", markLeft);
  document.addEventListener("visibilitychange", onVisibility);
  const timer = setTimeout(() => {
    cleanup();
    if (!left && !document.hidden) {
      window.open(fallbackUrl, "_blank", "noopener,noreferrer");
      if (typeof onFallback === "function") onFallback();
    }
  }, 1200);
  window.location.assign(protoUrl);
}

const app = typeof document !== "undefined" ? document.querySelector("#fabric-app") : null;

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "text") node.textContent = String(v);
    else if (k === "className") node.className = v;
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === "ariaCurrent") node.setAttribute("aria-current", String(v));
    else if (k === "ariaPressed") node.setAttribute("aria-pressed", String(v));
    else if (k === "ariaLabel") node.setAttribute("aria-label", String(v));
    else if (k === "ariaLive") node.setAttribute("aria-live", String(v));
    else if (k === "role") node.setAttribute("role", String(v));
    else if (k === "sandbox") node.setAttribute("sandbox", String(v));
    else if (k === "referrerPolicy") node.setAttribute("referrerpolicy", String(v));
    else if (k === "download") node.setAttribute("download", String(v));
    else if (k === "rel") node.setAttribute("rel", String(v));
    else if (k === "target") node.setAttribute("target", String(v));
    else if (k === "hidden") node.hidden = Boolean(v);
    else if (k === "disabled") node.disabled = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
};

if (app) {
  const scope = app.dataset.scope || "/";
  const prefix = scope === "/" ? "" : scope;
  const baseVersion = app.dataset.version || "live";

  let manifest = null;
  let filesMap = {};
  let datasetsMap = {};
  let currentTab = "files";
  let currentPath = "";
  let currentDataset = "";
  let currentText = "";
  let fileFilter = "";
  let editing = false;
  let previewUrl = null;
  let inboxThreadPath = null;
  let inboxMessages = [];
  let accountChecked = false;
  let currentAccount = null;
  let activeClaimCode = "";
  const origin = app.dataset.origin || location.origin;

  const statusLine =
    app.querySelector("#fabric-status") ||
    el("p", {
      id: "fabric-status",
      className: "fabric-status",
      role: "status",
      ariaLive: "polite",
    });
  const tabsBar = el("div", { className: "fabric-tabs", role: "group", ariaLabel: "Fabric sections" });
  const bodyHost = el("div");

  const setStatus = (msg) => {
    statusLine.textContent = msg;
  };

  const revokePreview = () => {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      previewUrl = null;
    }
  };

  const readUrlState = () => {
    const params = new URLSearchParams(location.search);
    const tab = params.get("tab");
    if (tab && ["files", "tools", "data", "inbox"].includes(tab)) {
      currentTab = tab;
    } else if (scope === "/" && !tab) {
      currentTab = "files";
    }
    currentPath = params.get("path") || "";
    currentDataset = params.get("dataset") || "";
  };

  const writeUrlState = () => {
    const params = new URLSearchParams();
    if (currentTab !== "files") params.set("tab", currentTab);
    if ((currentTab === "files" || currentTab === "tools") && currentPath) {
      params.set("path", currentPath);
    }
    if (currentTab === "data" && currentDataset) {
      params.set("dataset", currentDataset);
    }
    const qs = params.toString();
    const target = `${location.pathname}${qs ? `?${qs}` : ""}`;
    history.replaceState(null, "", target);
  };

  const computeSimpleDiff = (before, after) => {
    const a = before.replace(/\r\n/g, "\n").split("\n");
    const b = after.replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let end = 0;
    while (
      end < Math.min(a.length, b.length) - start &&
      a[a.length - 1 - end] === b[b.length - 1 - end]
    ) {
      end++;
    }
    const removed = a.slice(start, a.length - end);
    const added = b.slice(start, b.length - end);
    if (removed.length === 0 && added.length === 0) return "No changes yet.";
    out.push(`@@ line ${start + 1} @@`);
    for (const line of removed.slice(0, 60)) out.push(`-${line}`);
    if (removed.length > 60) out.push(`... (${removed.length - 60} more removed)`);
    for (const line of added.slice(0, 60)) out.push(`+${line}`);
    if (added.length > 60) out.push(`... (${added.length - 60} more added)`);
    return out.join("\n");
  };

  const submitPullRequest = async (filePath, newText, note, submitBtn, msgEl) => {
    const trimmedNote = note.trim();
    if (!trimmedNote) {
      msgEl.textContent = "Add a short note explaining what changed and why.";
      return;
    }
    submitBtn.disabled = true;
    msgEl.textContent = "Submitting change...";
    try {
      const res = await fetch(`${prefix}/_fabric/pull-requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          note: trimmedNote,
          base: manifest?.version || baseVersion,
          changes: [{ path: filePath, new: newText }],
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        msgEl.textContent = data?.error || `HTTP ${res.status}`;
        submitBtn.disabled = false;
        return;
      }
      let nextPath = null;
      if (data?.statusUrl) {
        try {
          const parsed = new URL(data.statusUrl, location.origin);
          if (parsed.origin === location.origin) nextPath = safePostPath(parsed.pathname);
        } catch {
          nextPath = null;
        }
      }
      if (nextPath) {
        const statusLink = el("a", { text: "Open pull request status page" });
        statusLink.href = safePostPath(nextPath);
        msgEl.replaceChildren(
          document.createTextNode(`Submitted PR #${data.id}. `),
          statusLink,
        );
      } else {
        msgEl.textContent = `Submitted PR #${data?.id ?? ""}.`;
      }
    } catch (err) {
      msgEl.textContent = `Submission failed: ${err.message}`;
    } finally {
      submitBtn.disabled = false;
    }
  };

  const copyText = async (text, button, resetLabel = "Copy") => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = false;
    }
    if (button) {
      button.textContent = ok ? "Copied" : "Copy failed";
      setTimeout(() => {
        button.textContent = resetLabel;
      }, 1500);
    }
    return ok;
  };

  const ensureAccountLoaded = async (onLoaded) => {
    if (accountChecked) return;
    accountChecked = true;
    try {
      const res = await fetch("/api/account-agents", {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.account) {
        currentAccount = data.account;
        if (typeof onLoaded === "function") onLoaded();
      }
    } catch {
      accountChecked = false;
    }
  };

  const buildAgentPanel = ({ targetLabel, getPrompt, getCommands }) => {
    const statusNote = el("span", { className: "fabric-status", role: "status", ariaLive: "polite" });
    statusNote.style.margin = "0";
    const promptArea = el("textarea", {
      className: "fabric-agent-prompt",
      ariaLabel: `Agent prompt for ${targetLabel}`,
      readonly: "true",
    });
    promptArea.readOnly = true;
    const cmdList = el("div", { style: "display:grid;gap:.65rem;" });
    const accountRow = el("div", { className: "fabric-cmd-row" });
    const launcherAnchors = new Map();

    const syncContent = () => {
      const prompt = getPrompt();
      promptArea.value = prompt;
      for (const item of buildAgentLaunchers(prompt)) {
        const anchor = launcherAnchors.get(item.id);
        const safeUrl = safeHref(item.url);
        if (anchor && safeUrl) anchor.href = safeHref(safeUrl);
      }
      cmdList.replaceChildren(
        ...getCommands().map((cmd) => {
          const btn = el("button", {
            type: "button",
            className: "fabric-agent-chip",
            text: "Copy",
            onClick: () => copyText(cmd.command, btn, "Copy"),
          });
          return el(
            "div",
            {},
            el("div", { className: "fabric-cmd-row" }, el("strong", { text: cmd.label }), btn),
            el("pre", { className: "codebox", text: cmd.command }),
          );
        }),
      );
      if (currentAccount) {
        const mintBtn = el("button", {
          type: "button",
          className: "fabric-agent-chip",
          text: activeClaimCode ? "Regenerate one-time claim code" : "Add one-time claim code",
        });
        mintBtn.addEventListener("click", async () => {
          mintBtn.disabled = true;
          statusNote.textContent = "Generating claim code…";
          try {
            const res = await fetch("/api/account-agents", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "same-origin",
              body: JSON.stringify({ action: "claim-code" }),
            });
            const data = await res.json().catch(() => null);
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            activeClaimCode = data.claimCode;
            syncContent();
            statusNote.textContent = `Added ${data.claimCode} (single-use, 15 min).`;
          } catch (err) {
            statusNote.textContent = err.message;
          } finally {
            mintBtn.disabled = false;
          }
        });
        const acctLink = el("a", { text: "Connected agents" });
        acctLink.href = safePostPath("/account/#account-agents-section");
        accountRow.replaceChildren(
          el("span", {}, "Signed in as ", el("strong", { text: currentAccount.displayName }), " · ", acctLink),
          mintBtn,
        );
      } else {
        const signInLink = el("a", { text: "Sign in at /account/" });
        signInLink.href = safePostPath("/account/");
        accountRow.replaceChildren(
          el("span", {}, "Want verified attribution? ", signInLink, " to connect your agent, or run anonymously."),
        );
      }
    };

    const copyPromptBtn = el("button", {
      type: "button",
      className: "fabric-agent-chip",
      text: "Copy prompt",
      onClick: async () => {
        const ok = await copyText(promptArea.value, copyPromptBtn, "Copy prompt");
        statusNote.textContent = ok ? "Prompt copied." : "Select and copy the prompt below.";
      },
    });

    const bar = el(
      "div",
      { className: "fabric-agent-bar" },
      el("span", { className: "fabric-agent-bar-label", text: "Agent:" }),
      copyPromptBtn,
    );

    for (const item of buildAgentLaunchers("")) {
      const anchor = el("a", {
        className: "fabric-agent-chip",
        target: "_blank",
        rel: "noopener noreferrer",
        text: item.label,
      });
      const safeUrl = safeHref(item.url);
      if (safeUrl) anchor.href = safeHref(safeUrl);
      if (item.protocol) {
        anchor.addEventListener("click", (event) => {
          navigator.clipboard?.writeText(promptArea.value).catch(() => {});
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
            statusNote.textContent = "Prompt copied.";
            return;
          }
          event.preventDefault();
          const protoUrl = item.protocol.replace("{q}", encodeURIComponent(promptArea.value));
          statusNote.textContent = "Opening desktop app…";
          launchWithFallback(protoUrl, anchor.href, () => {
            statusNote.textContent = "Opened web app (prompt copied).";
          });
        });
      }
      launcherAnchors.set(item.id, anchor);
      bar.append(anchor);
    }

    bar.append(
      el("button", {
        type: "button",
        className: "fabric-agent-chip",
        text: "Gemini",
        onClick: async () => {
          await navigator.clipboard?.writeText(promptArea.value).catch(() => {});
          statusNote.textContent = "Prompt copied. Paste in Gemini.";
          window.open("https://gemini.google.com/app", "_blank", "noopener,noreferrer");
        },
      }),
      statusNote,
    );

    const copyPromptDetailsBtn = el("button", {
      type: "button",
      className: "fabric-agent-chip",
      text: "Copy prompt",
      onClick: () => copyText(promptArea.value, copyPromptDetailsBtn, "Copy prompt"),
    });

    const details = el(
      "details",
      { className: "fabric-agent-details" },
      el("summary", { text: `Agent prompt & curl commands for ${targetLabel}` }),
      el(
        "div",
        { className: "fabric-agent-body" },
        accountRow,
        el("div", { className: "fabric-cmd-row" }, el("strong", { text: "Prompt for your agent" }), copyPromptDetailsBtn),
        promptArea,
        cmdList,
      ),
    );

    syncContent();
    ensureAccountLoaded(syncContent);

    return { bar, details };
  };

  const renderNumberedCode = (text) => {
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    const container = el("div", { className: "fabric-lines" });
    const limit = Math.min(lines.length, 2000);
    for (let i = 0; i < limit; i++) {
      container.append(
        el(
          "div",
          { className: "fabric-line" },
          el("span", { className: "fabric-ln", text: i + 1 }),
          el("code", { text: lines[i] }),
        ),
      );
    }
    if (lines.length > limit) {
      container.append(
        el(
          "div",
          { className: "fabric-line" },
          el("span", { className: "fabric-ln", text: "..." }),
          el("code", { text: `(${lines.length - limit} more lines truncated in view)` }),
        ),
      );
    }
    return container;
  };

  const loadFile = async (repoPath, { updateUrl = true, forceCenter = false } = {}) => {
    revokePreview();
    currentPath = repoPath;
    editing = false;
    if (updateUrl) writeUrlState();
    setStatus(`Loading ${repoPath}...`);
    try {
      const res = await fetch(`${prefix}/_fabric/source/live/${encodeRepoPath(repoPath)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      currentText = await res.text();
      setStatus(`${repoPath} (${currentText.length.toLocaleString()} bytes)`);
      renderActiveTab({ forceCenter });
    } catch (err) {
      currentText = "";
      setStatus(`Could not load ${repoPath}: ${err.message}`);
      renderActiveTab({ forceCenter });
    }
  };

  const buildFilePane = (isToolMode = false) => {
    const pane = el("section", { className: "fabric-pane" });
    if (!currentPath) {
      pane.append(
        el("p", {
          className: "fabric-status",
          text: isToolMode
            ? "Pick a standalone HTML tool on the left to inspect its source, edit it, and run a sandboxed live preview."
            : "Pick a file on the left to read its source or propose a change.",
        }),
      );
      return pane;
    }

    const rawUrl = `${prefix}/_fabric/source/live/${encodeRepoPath(currentPath)}`;
    const rawLink = el("a", { className: "fabric-btn", text: "Raw" });
    const safeRaw = safePostPath(rawUrl);
    if (safeRaw) rawLink.href = safePostPath(safeRaw);

    const toolbar = el(
      "div",
      { className: "fabric-toolbar" },
      el("strong", { text: currentPath }),
      rawLink,
      el("button", {
        type: "button",
        className: "fabric-btn",
        text: "Copy link",
        onClick: async (ev) => {
          const btn = ev.currentTarget;
          await navigator.clipboard.writeText(location.href).catch(() => {});
          btn.textContent = "Copied";
          setTimeout(() => {
            btn.textContent = "Copy link";
          }, 1500);
        },
      }),
      el("button", {
        type: "button",
        className: "fabric-btn fabric-btn-primary",
        text: editing ? "View source" : "Edit & propose change",
        onClick: () => {
          editing = !editing;
          renderActiveTab();
        },
      }),
    );

    if (isToolMode && currentPath.startsWith("static/")) {
      const toolUrl = `/${currentPath.slice("static/".length)}`;
      const safeTool = safePostPath(toolUrl);
      if (safeTool) {
        const openLink = el("a", { className: "fabric-btn", text: "Open live tool" });
        openLink.href = safePostPath(safeTool);
        toolbar.append(openLink);

        const dlLink = el("a", {
          className: "fabric-btn",
          text: "Download HTML",
          download: currentPath.split("/").at(-1),
        });
        dlLink.href = safePostPath(safeTool);
        toolbar.append(dlLink);
      }
    }

    pane.append(toolbar);

    const agentPanel = buildAgentPanel({
      targetLabel: currentPath,
      getPrompt: () =>
        buildFileAgentPrompt({
          origin,
          prefix,
          repoPath: currentPath,
          version: manifest?.version || baseVersion,
          account: currentAccount,
          claimCode: activeClaimCode,
        }),
      getCommands: () =>
        buildFileCurlCommands({
          origin,
          prefix,
          repoPath: currentPath,
          version: manifest?.version || baseVersion,
          claimCode: activeClaimCode,
        }),
    });
    pane.append(agentPanel.bar, agentPanel.details);

    if (!editing && !isToolMode) {
      pane.append(renderNumberedCode(currentText));
      return pane;
    }

    const editor = el("textarea", {
      className: "fabric-editor",
      ariaLabel: `Edit ${currentPath}`,
      spellcheck: "false",
    });
    editor.value = currentText;

    const noteInput = el("input", {
      type: "text",
      className: "fabric-note-input",
      placeholder: "What changed and why?",
      ariaLabel: "Pull request note",
    });
    const submitBtn = el("button", {
      type: "button",
      className: "fabric-btn fabric-btn-primary",
      text: "Submit change to Paul",
    });
    const msgEl = el("p", { className: "fabric-status", role: "status" });

    if (isToolMode) {
      const iframe = el("iframe", {
        className: "fabric-preview",
        sandbox: "allow-scripts",
        referrerPolicy: "no-referrer",
        title: `Sandboxed preview of ${currentPath}`,
      });
      const updatePreview = () => {
        revokePreview();
        const blob = new Blob([editor.value], { type: "text/html; charset=utf-8" });
        previewUrl = URL.createObjectURL(blob);
        iframe.src = previewUrl;
      };
      updatePreview();

      const refreshBtn = el("button", {
        type: "button",
        className: "fabric-btn",
        text: "Refresh sandbox preview",
        onClick: updatePreview,
      });
      const copyHtmlBtn = el("button", {
        type: "button",
        className: "fabric-btn",
        text: "Copy HTML",
        onClick: async () => {
          await navigator.clipboard.writeText(editor.value).catch(() => {});
          copyHtmlBtn.textContent = "Copied";
          setTimeout(() => {
            copyHtmlBtn.textContent = "Copy HTML";
          }, 1500);
        },
      });
      toolbar.append(refreshBtn, copyHtmlBtn);

      const split = el("div", { className: "fabric-split" }, editor, iframe);
      pane.append(split);
      pane.append(
        el("p", {
          className: "fabric-status",
          text: "Preview runs in an opaque-origin sandbox (sandbox=\"allow-scripts\", no same-origin access).",
        }),
      );
    } else {
      const diffBox = el("pre", { className: "codebox", text: "No changes yet." });
      editor.addEventListener("input", () => {
        diffBox.textContent = computeSimpleDiff(currentText, editor.value);
      });
      pane.append(editor, el("h2", { text: "Diff preview" }), diffBox);
    }

    submitBtn.addEventListener("click", () =>
      submitPullRequest(currentPath, editor.value, noteInput.value, submitBtn, msgEl),
    );
    pane.append(noteInput, submitBtn, msgEl);
    return pane;
  };

  const renderFilesTab = () => {
    const filterInput = el("input", {
      type: "search",
      className: "fabric-filter",
      placeholder: "Filter files...",
      ariaLabel: "Filter files",
    });
    filterInput.value = fileFilter;
    const listEl = el("ul", { className: "fabric-list" });
    const allPaths = Object.keys(filesMap).sort();

    const drawList = () => {
      const q = filterInput.value.trim().toLowerCase();
      const shown = allPaths.filter((p) => !q || p.toLowerCase().includes(q));
      listEl.replaceChildren(
        ...shown.map((p) =>
          el(
            "li",
            {},
            el("button", {
              type: "button",
              text: p,
              ariaCurrent: p === currentPath ? "true" : false,
              onClick: () => loadFile(p),
            }),
          ),
        ),
      );
    };
    filterInput.addEventListener("input", () => {
      fileFilter = filterInput.value;
      drawList();
    });
    drawList();

    return el(
      "div",
      { className: "fabric-grid" },
      el("aside", { className: "fabric-sidebar" }, filterInput, listEl),
      buildFilePane(false),
    );
  };

  const renderToolsTab = () => {
    const tools = manifest?.tools || [];
    const listEl = el("ul", { className: "fabric-list" });
    listEl.replaceChildren(
      ...tools.map((tool) =>
        el(
          "li",
          {},
          el("button", {
            type: "button",
            text: `${tool.name} (${tool.path.replace(/^static\//, "")})`,
            ariaCurrent: tool.path === currentPath ? "true" : false,
            onClick: () => loadFile(tool.path),
          }),
        ),
      ),
    );
    return el(
      "div",
      { className: "fabric-grid" },
      el(
        "aside",
        { className: "fabric-sidebar" },
        el("p", { className: "fabric-status", text: `${tools.length} standalone HTML tools` }),
        listEl,
      ),
      buildFilePane(true),
    );
  };

  const renderDataTab = () => {
    const names = Object.keys(datasetsMap).sort();
    const listEl = el("ul", { className: "fabric-list" });
    const pane = el("section", { className: "fabric-pane" });

    const loadDataset = async (name) => {
      currentDataset = name;
      for (const b of listEl.querySelectorAll("button")) {
        if (b.textContent === name) b.setAttribute("aria-current", "true");
        else b.removeAttribute("aria-current");
      }
      writeUrlState();
      const info = datasetsMap[name];
      if (!info) return;
      pane.replaceChildren(el("p", { className: "fabric-status", text: `Loading ${name}...` }));
      try {
        const res = await fetch(`${prefix}/_fabric/data/live/${encodeURIComponent(name)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        const dlLink = el("a", { className: "fabric-btn", text: "Open raw dataset" });
        const safeUrl = safePostPath(info.url);
        if (safeUrl) dlLink.href = safePostPath(safeUrl);
        const datasetAgent = buildAgentPanel({
          targetLabel: name,
          getPrompt: () =>
            buildDatasetAgentPrompt({
              origin,
              prefix,
              datasetName: name,
              account: currentAccount,
              claimCode: activeClaimCode,
            }),
          getCommands: () =>
            buildDatasetCurlCommands({
              origin,
              prefix,
              datasetName: name,
              claimCode: activeClaimCode,
            }),
        });
        pane.replaceChildren(
          el("div", { className: "fabric-toolbar" }, el("strong", { text: name }), dlLink),
          datasetAgent.bar,
          datasetAgent.details,
          el("p", { className: "fabric-status", text: info.description || "" }),
          info.hash
            ? el("p", { className: "fabric-status", text: `SHA-256: ${info.hash}` })
            : null,
          el("pre", {
            className: "codebox",
            text:
              text.length > 40_000
                ? `${text.slice(0, 40_000)}\n\n... (truncated in preview; open raw dataset for full file)`
                : text,
          }),
        );
      } catch (err) {
        pane.replaceChildren(
          el("p", { className: "fabric-status", text: `Failed to load ${name}: ${err.message}` }),
        );
      }
    };

    listEl.replaceChildren(
      ...names.map((name) =>
        el(
          "li",
          {},
          el("button", {
            type: "button",
            text: name,
            ariaCurrent: name === currentDataset ? "true" : false,
            onClick: () => loadDataset(name),
          }),
        ),
      ),
    );

    if (currentDataset && datasetsMap[currentDataset]) {
      loadDataset(currentDataset);
    } else if (names.length > 0) {
      pane.append(
        el("p", {
          className: "fabric-status",
          text: "Pick a dataset on the left to inspect or download it.",
        }),
      );
    } else {
      pane.append(el("p", { className: "fabric-status", text: "No datasets in this scope." }));
    }

    return el(
      "div",
      { className: "fabric-grid" },
      el("aside", { className: "fabric-sidebar" }, listEl),
      pane,
    );
  };

  const renderInboxTab = () => {
    const pane = el("section", { className: "fabric-pane" });
    const transcript = el("div");
    for (const msg of inboxMessages) {
      transcript.append(
        el(
          "div",
          { className: "fabric-msg" },
          el("strong", { text: msg.role === "visitor" ? "You" : "aifoc.us Fabric inbox" }),
          el("p", { text: msg.body }),
        ),
      );
    }

    const input = el("textarea", {
      className: "fabric-editor",
      placeholder:
        "Ask about aifoc.us code, datasets, or send feedback.\nOptional line: Reply-To: https://example.com/hook",
      ariaLabel: "Fabric inbox message",
    });
    input.style.minHeight = "120px";

    const sendBtn = el("button", {
      type: "button",
      className: "fabric-btn fabric-btn-primary",
      text: inboxThreadPath ? "Send follow-up" : "Send to inbox",
    });
    const info = el("p", {
      className: "fabric-status",
      text: inboxThreadPath
        ? `Conversation: ${inboxThreadPath}`
        : "Grounded in aifoc.us essays and datasets. Messages are saved for Paul to review.",
    });

    sendBtn.addEventListener("click", async () => {
      const body = input.value.trim();
      if (!body) {
        info.textContent = "Write a message first.";
        return;
      }
      sendBtn.disabled = true;
      info.textContent = "Sending...";
      try {
        const target = inboxThreadPath || `${prefix}/_fabric/inbox`;
        const res = await fetch(target, {
          method: "POST",
          headers: { "Content-Type": "text/plain; charset=utf-8" },
          body,
        });
        const reply = await res.text();
        if (!res.ok) {
          info.textContent = reply || `HTTP ${res.status}`;
          return;
        }
        const loc = res.headers.get("Location");
        if (loc) inboxThreadPath = safePostPath(loc) || inboxThreadPath;
        inboxMessages.push({ role: "visitor", body }, { role: "agent", body: reply.trim() });
        renderActiveTab();
      } catch (err) {
        info.textContent = `Request failed: ${err.message}`;
      } finally {
        sendBtn.disabled = false;
      }
    });

    pane.append(transcript, input, sendBtn, info);
    return pane;
  };

  const renderTabs = () => {
    const items = [
      ["files", `Files (${Object.keys(filesMap).length})`],
      ...(scope === "/" ? [["tools", `Standalone tools (${manifest?.tools?.length || 0})`]] : []),
      ["data", `Datasets (${Object.keys(datasetsMap).length})`],
      ["inbox", "Inbox"],
    ];
    tabsBar.replaceChildren(
      ...items.map(([id, label]) =>
        el("button", {
          type: "button",
          text: label,
          ariaPressed: currentTab === id ? "true" : "false",
          onClick: () => {
            revokePreview();
            currentTab = id;
            writeUrlState();
            renderActiveTab();
          },
        }),
      ),
    );
  };

  const syncSidebarScroll = (savedScrollTop, forceCenter = false) => {
    const sidebar = bodyHost.querySelector(".fabric-sidebar");
    if (!sidebar) return;
    if (savedScrollTop !== null && !forceCenter) {
      sidebar.scrollTop = savedScrollTop;
    }
    const activeBtn = sidebar.querySelector('button[aria-current="true"]');
    if (!activeBtn) return;
    const sidebarRect = sidebar.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    const relTop = btnRect.top - sidebarRect.top + sidebar.scrollTop;
    const relBottom = relTop + btnRect.height;
    const viewTop = sidebar.scrollTop;
    const viewBottom = viewTop + sidebar.clientHeight;
    if (
      forceCenter ||
      savedScrollTop === null ||
      relTop < viewTop ||
      relBottom > viewBottom
    ) {
      sidebar.scrollTop = Math.max(
        0,
        relTop - sidebar.clientHeight / 2 + btnRect.height / 2,
      );
    }
  };

  const renderActiveTab = ({ forceCenter = false } = {}) => {
    const prevSidebar = bodyHost.querySelector(".fabric-sidebar");
    const savedScrollTop = prevSidebar ? prevSidebar.scrollTop : null;
    renderTabs();
    let content;
    if (currentTab === "tools" && scope === "/") content = renderToolsTab();
    else if (currentTab === "data") content = renderDataTab();
    else if (currentTab === "inbox") content = renderInboxTab();
    else content = renderFilesTab();
    bodyHost.replaceChildren(content);
    syncSidebarScroll(savedScrollTop, forceCenter);
  };

  const init = async () => {
    readUrlState();
    if (!statusLine.isConnected) app.append(statusLine);
    app.append(tabsBar, bodyHost);
    try {
      const [metaRes, filesRes, dataRes] = await Promise.all([
        fetch(`${prefix}/_fabric`, { headers: { Accept: "application/json" } }),
        fetch(`${prefix}/_fabric/source/live`, { headers: { Accept: "application/json" } }),
        fetch(`${prefix}/_fabric/data/live`, { headers: { Accept: "application/json" } }),
      ]);
      if (!metaRes.ok || !filesRes.ok) {
        throw new Error(`HTTP ${metaRes.status}/${filesRes.status}`);
      }
      manifest = await metaRes.json();
      filesMap = await filesRes.json();
      datasetsMap = dataRes.ok ? await dataRes.json() : {};
      setStatus(
        `Version ${manifest.version} · ${Object.keys(filesMap).length} files · scope ${scope}`,
      );
      if ((currentTab === "files" || currentTab === "tools") && currentPath) {
        if (filesMap[currentPath]) {
          await loadFile(currentPath, { updateUrl: false, forceCenter: true });
        } else {
          setStatus(`File not found in this scope: ${currentPath}`);
          currentPath = "";
          renderActiveTab();
        }
      } else {
        renderActiveTab();
      }
    } catch (err) {
      setStatus(`Failed to load Fabric metadata: ${err.message}`);
    }
  };

  window.addEventListener("popstate", () => {
    const prevPath = currentPath;
    readUrlState();
    if (
      (currentTab === "files" || currentTab === "tools") &&
      currentPath &&
      currentPath !== prevPath &&
      filesMap[currentPath]
    ) {
      loadFile(currentPath, { updateUrl: false, forceCenter: true });
    } else {
      renderActiveTab();
    }
  });

  init();
}
