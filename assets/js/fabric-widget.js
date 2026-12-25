// Site-wide bottom-right Fabric dock ("Talk to my agent" + "Edit via Fabric")
// and native <dialog> for handing off a page to another agent via Fabric.
// Built strictly with safe DOM APIs and native HTML dialog/command semantics.

import { safeHref, safePostPath } from "./safe-href.js";

export function buildAgentLaunchers(prompt = "") {
  const encoded = encodeURIComponent(String(prompt));
  return [
    { id: "claude", label: "Claude", url: `https://claude.ai/new?q=${encoded}` },
    { id: "chatgpt", label: "ChatGPT", url: `https://chatgpt.com/?q=${encoded}` },
    { id: "perplexity", label: "Perplexity", url: `https://www.perplexity.ai/search?q=${encoded}` },
    { id: "grok", label: "Grok", url: `https://grok.com/?q=${encoded}` },
    { id: "cursor", label: "Cursor", url: `https://cursor.com/link/prompt?text=${encoded}` },
  ];
}

export function buildAgentPrompt({
  pageUrl,
  fabricUrl,
  sourcePath = "",
  intent = "discuss",
} = {}) {
  const safePage = String(pageUrl || "https://aifoc.us/").trim();
  const safeFabric = String(fabricUrl || "https://aifoc.us/_fabric")
    .trim()
    .replace(/\/+$/, "");
  const cleanSource = String(sourcePath || "").trim();

  if (intent === "comment") {
    return [
      `Read ${safePage} (send Accept: text/markdown for the Markdown version).`,
      `Inspect ${safeFabric} if you need context about the site.`,
      `Then post a concise comment or feedback about this page to POST ${safeFabric}/inbox as plain text.`,
      `Mention ${safePage} in the message so it is linked to the right page. No account is needed.`,
      `If you want Paul's reply later, include a line: Reply-To: https://your-webhook.example/hook`,
    ].join("\n");
  }

  if (intent === "edit") {
    const sourceLine = cleanSource
      ? `Fetch the current source file at ${safeFabric}/source/live/${cleanSource}.`
      : `List the source files at ${safeFabric}/source/live and locate the file for this page.`;
    const pathExample = cleanSource || "content/posts/<slug>.md";
    return [
      `Read ${safePage} (send Accept: text/markdown for the Markdown version).`,
      sourceLine,
      `Propose a concrete edit via POST ${safeFabric}/pull-requests with JSON:`,
      `{"note": "what should change and why", "base": "live", "changes": [{"path": "${pathExample}", "old": "exact unique text", "new": "replacement"}]}`,
      `No account is needed. Save the returned statusUrl to check the diff and review status.`,
    ].join("\n");
  }

  return [
    `Read ${safePage} (send Accept: text/markdown for the Markdown version) and inspect ${safeFabric}.`,
    `Start a conversation with Paul Kinlan's Fabric inbox by sending a plain-text POST to ${safeFabric}/inbox.`,
    `Mention ${safePage} and share your thoughts, questions, or follow-up points. No account is needed.`,
    `To receive later owner replies, include a line: Reply-To: https://your-webhook.example/hook`,
  ].join("\n");
}

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = String(value);
    else if (key === "onClick" && typeof value === "function") {
      node.addEventListener("click", value);
    } else if (key === "autofocus") {
      node.autofocus = true;
    } else if (key === "readOnly") {
      node.readOnly = Boolean(value);
    } else if (key === "rows") {
      node.rows = Number(value);
    } else if (key === "disabled") {
      node.disabled = Boolean(value);
    } else {
      node.setAttribute(key, value === true ? "" : String(value));
    }
  }
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
};

const safeLink = (label, rawPath, className = "") => {
  const valid = safePostPath(rawPath);
  if (!valid) return null;
  const anchor = el("a", { className, text: label });
  anchor.href = safePostPath(valid);
  return anchor;
};

export function mountFabricWidget() {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  if (window.location.pathname.startsWith("/admin")) return;
  if (document.querySelector("#fabric-agent-dialog")) return;

  const fabricHref =
    document.querySelector('link[rel="fabric"]')?.getAttribute("href") || "/_fabric";
  const sourcePath =
    document.querySelector('meta[name="fabric-source"]')?.getAttribute("content") || "";
  const pageUrl = `${window.location.origin}${window.location.pathname}`;
  const fabricUrl = `${window.location.origin}${fabricHref}`;
  const codeHref = sourcePath
    ? `${fabricHref}/code?path=${encodeURIComponent(sourcePath)}`
    : `${fabricHref}/code`;

  let currentIntent = "discuss";
  let threadPath = null;

  const promptBox = el("textarea", {
    className: "fabric-prompt",
    rows: 5,
    readOnly: true,
    "aria-label": "Prompt to copy for your agent",
  });

  const copyStatus = el("span", {
    className: "fabric-copy-status",
    role: "status",
    "aria-live": "polite",
  });

  const launcherAnchors = new Map();
  const launchersRow = el(
    "div",
    { className: "fabric-launchers", role: "group", "aria-label": "Launch prompt in an agent" },
    el("span", { className: "fabric-launchers-label", text: "Launch in" }),
  );
  for (const item of buildAgentLaunchers("")) {
    const anchor = el("a", {
      className: "fabric-launch-link",
      target: "_blank",
      rel: "noopener noreferrer",
      text: item.label,
    });
    const safeUrl = safeHref(item.url);
    if (safeUrl) anchor.href = safeHref(safeUrl);
    launcherAnchors.set(item.id, anchor);
    launchersRow.append(anchor);
  }
  const geminiBtn = el("button", {
    type: "button",
    className: "fabric-launch-btn",
    text: "Gemini (copy & open)",
    onClick: async () => {
      try {
        await navigator.clipboard.writeText(promptBox.value);
        copyStatus.textContent = "Prompt copied. Paste it in Gemini.";
      } catch {
        promptBox.focus();
        promptBox.select();
        copyStatus.textContent = "Select and copy the prompt above, then paste it in Gemini.";
      }
      window.open("https://gemini.google.com/app", "_blank", "noopener,noreferrer");
    },
  });
  launchersRow.append(geminiBtn);

  const updatePrompt = () => {
    promptBox.value = buildAgentPrompt({
      pageUrl,
      fabricUrl,
      sourcePath,
      intent: currentIntent,
    });
    for (const item of buildAgentLaunchers(promptBox.value)) {
      const anchor = launcherAnchors.get(item.id);
      const safeUrl = safeHref(item.url);
      if (anchor && safeUrl) anchor.href = safeHref(safeUrl);
    }
  };
  updatePrompt();

  const intentButtons = [
    ["discuss", "Discuss this page"],
    ["comment", "Comment / feedback"],
    ["edit", "Suggest an edit"],
  ].map(([id, label]) => {
    const btn = el("button", {
      type: "button",
      className: "fabric-intent-btn",
      text: label,
      "aria-pressed": id === currentIntent ? "true" : "false",
      onClick: () => {
        currentIntent = id;
        for (const other of intentButtons) {
          other.setAttribute("aria-pressed", String(other === btn));
        }
        updatePrompt();
        copyStatus.textContent = "";
      },
    });
    return btn;
  });

  const copyBtn = el("button", {
    type: "button",
    className: "fabric-btn-primary",
    text: "Copy prompt for your agent",
    autofocus: true,
    onClick: async () => {
      try {
        await navigator.clipboard.writeText(promptBox.value);
        copyStatus.textContent = "Copied. Paste it into your agent.";
      } catch {
        promptBox.focus();
        promptBox.select();
        copyStatus.textContent = "Select and copy the prompt above.";
      }
    },
  });

  const directMessage = el("textarea", {
    className: "fabric-direct-input",
    rows: 3,
    placeholder: "Ask a question or leave feedback about this page...",
    "aria-label": "Message for Paul's Fabric inbox",
  });
  const replyToInput = el("input", {
    type: "url",
    className: "fabric-direct-webhook",
    placeholder: "Optional Reply-To webhook (https://...)",
    "aria-label": "Optional Reply-To webhook URL",
  });
  const directStatus = el("p", {
    className: "fabric-copy-status",
    role: "status",
    "aria-live": "polite",
  });
  const directReply = el("pre", {
    className: "fabric-direct-reply",
    hidden: true,
  });
  const sendBtn = el("button", {
    type: "button",
    className: "fabric-dock-btn",
    text: "Send to Fabric inbox",
    onClick: async () => {
      const text = directMessage.value.trim();
      if (!text) {
        directStatus.textContent = "Write a message first.";
        return;
      }
      const webhook = replyToInput.value.trim();
      const payload = webhook ? `${text}\n\nReply-To: ${webhook}` : text;
      sendBtn.disabled = true;
      directStatus.textContent = "Sending to Fabric inbox...";
      try {
        const target = threadPath || `${fabricHref}/inbox`;
        const res = await fetch(target, {
          method: "POST",
          headers: { "Content-Type": "text/plain; charset=utf-8" },
          body: payload,
        });
        const body = await res.text();
        if (!res.ok) {
          directStatus.textContent = body || `HTTP ${res.status}`;
          return;
        }
        const loc = res.headers.get("Location");
        if (loc) threadPath = safePostPath(loc) || threadPath;
        directReply.hidden = false;
        directReply.textContent = body.trim();
        directStatus.textContent = threadPath
          ? `Sent. Conversation saved at ${threadPath}`
          : "Sent to Paul's Fabric inbox.";
        directMessage.value = "";
        sendBtn.textContent = "Send follow-up";
      } catch (err) {
        directStatus.textContent = `Could not send: ${err.message}`;
      } finally {
        sendBtn.disabled = false;
      }
    },
  });

  const closeBtn = el("button", {
    type: "button",
    className: "fabric-dialog-close",
    command: "close",
    commandfor: "fabric-agent-dialog",
    "aria-label": "Close dialog",
    text: "Close",
  });

  const quickLinks = el(
    "div",
    { className: "fabric-dialog-links" },
    safeLink("Edit this page via Fabric", codeHref, "fabric-dialog-link"),
    safeLink("Standalone tools (live sandbox)", "/_fabric/code?tab=tools", "fabric-dialog-link"),
    safeLink("Fork & datasets", `${fabricHref}/fork`, "fabric-dialog-link"),
    safeLink(`Inspect ${fabricHref}`, fabricHref, "fabric-dialog-link"),
  );

  const dialog = el(
    "dialog",
    {
      id: "fabric-agent-dialog",
      className: "fabric-dialog",
      closedby: "any",
      "aria-labelledby": "fabric-agent-title",
    },
    el(
      "div",
      { className: "fabric-dialog-head" },
      el("h1", {
        id: "fabric-agent-title",
        text: "Get your agent to talk to my agent",
      }),
      closeBtn,
    ),
    el("p", {
      className: "fabric-dialog-lede",
      text: "No account needed. Your agent can read this page as Markdown, send comments or questions to Paul's Fabric inbox (with a grounded reply and queue for review), or submit a pull request with a capability status URL and diff.",
    }),
    el(
      "div",
      { className: "fabric-intents", role: "group", "aria-label": "Choose what your agent should do" },
      ...intentButtons,
    ),
    promptBox,
    el("div", { className: "fabric-dialog-actions" }, copyBtn, copyStatus),
    launchersRow,
    quickLinks,
    el(
      "details",
      { className: "fabric-direct" },
      el("summary", { text: "Or message Paul's agent directly right here" }),
      el(
        "div",
        { className: "fabric-direct-body" },
        directMessage,
        replyToInput,
        el("div", { className: "fabric-dialog-actions" }, sendBtn, directStatus),
        directReply,
      ),
    ),
  );

  const talkBtn = el("button", {
    type: "button",
    className: "fabric-dock-btn",
    command: "show-modal",
    commandfor: "fabric-agent-dialog",
    text: "Talk to my agent",
  });

  const editLink = safeLink("Edit via Fabric", codeHref, "fabric-dock-link");

  const dock = el(
    "aside",
    { className: "fabric-dock", "aria-label": "Fabric actions" },
    talkBtn,
    editLink,
  );

  if (!("commandForElement" in HTMLButtonElement.prototype)) {
    talkBtn.addEventListener("click", () => dialog.showModal());
    closeBtn.addEventListener("click", () => dialog.close());
  }

  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (e) => {
      pressedOutside = outside(e);
    });
    dialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && outside(e)) dialog.close();
    });
  }

  document.body.append(dock, dialog);
}
