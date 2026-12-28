// WebMCP integration for aifoc.us
// Spec: https://webmachinelearning.github.io/webmcp/
//
// Registers tools on navigator.modelContext so MCP-capable agents running
// in the browser can contact Paul and explore the article catalogue.

import { articleFetchPath, findArticle } from "./article-url.js";
import { reportCalls } from "./page-reports.js";
import { loadArticleIndex, searchSite } from "./site-search.js";

const OWNER_EMAIL = "paul@aifoc.us";

const textResult = (text) => ({ content: [{ type: "text", text }] });

// Tool arguments come from a model, and inputSchema is an annotation here: no
// handler enforces it, so each execute must police its own inputs (aifocus-mbs0,
// same reasoning as the read_article url guard). A non-numeric limit would
// slice to an empty list and a negative one truncates from the end - both
// silently wrong - so limits coerce to the schema's clamped integer range and
// string arguments reject with the same kind of message read_article returns.
const clampedLimit = (value, fallback, max) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), max) : fallback;
};

// What the user is asked to approve before propose_fabric_change posts. It is
// built from the same `changes` array that is sent, and the file list comes
// before the model-written note, so the note cannot stand in for the payload.
// Browsers cut long dialogs off (Chrome at about 2,000 characters), so every
// part is bounded and a call with more files than can be listed is refused.
const MAX_CONFIRM_CHANGES = 5;
const visible = (text, max) => {
  const shown = String(text)
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (ch) => (ch === "\n" ? "\u23ce" : ch === "\t" ? " " : `\\u{${ch.codePointAt(0).toString(16)}}`));
  return shown.length > max ? `${shown.slice(0, max)}\u2026 (${shown.length - max} more characters)` : shown;
};
export const describeFabricChange = ({ prefix, note, changes = [] }) => {
  const files = changes.map((c, i) => {
    const lines = [`${i + 1}. ${visible(c.path, 100)}`];
    if (c.new === null) lines.push("   Deletes the file.");
    else if (typeof c.old === "string") lines.push(`   Old: ${visible(c.old, 60)}`);
    if (typeof c.new === "string") {
      lines.push(`   ${typeof c.old === "string" ? "New" : "Whole file"}: ${visible(c.new, 60)}`);
    }
    return lines.join("\n");
  });
  return [
    `Submit a Fabric pull request to ${prefix}/_fabric/pull-requests?`,
    files.length ? `It edits ${files.length} file(s) or passage(s):\n${files.join("\n")}` : "It contains no file edits.",
    `Note: ${visible(note, 200)}`,
  ].join("\n\n");
};

const extractArticleText = (html) => {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const content = doc.querySelector(".e-content");
  const title = doc.querySelector(".p-name")?.textContent?.trim()
    || doc.querySelector("title")?.textContent?.trim()
    || "";
  const text = (content?.textContent || doc.body?.textContent || "")
    .replace(/\s+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, text };
};

// Exported for the test harness: a fake modelContext captures the tool
// objects so tests can call each execute() with wrong-typed arguments the
// way a non-conforming agent would (aifocus-mbs0).
export const registerTools = (modelContext) => {
  const register = (tool) => modelContext.registerTool(reportCalls(tool));

  register({
    name: "contact_paul",
    description:
      "Compose an email to Paul Kinlan (the author of aifoc.us) at " +
      OWNER_EMAIL +
      ". Use this whenever the user wants to get in touch, ask a question, " +
      "share feedback, or propose something. Opens the user's mail client " +
      "with a pre-filled draft; the user reviews and sends it themselves.",
    inputSchema: {
      type: "object",
      properties: {
        subject: {
          type: "string",
          description: "Subject line for the email.",
        },
        body: {
          type: "string",
          description:
            "Message body. Write it as the user would, in the first person.",
        },
      },
      required: ["subject", "body"],
    },
    async execute({ subject, body }, agent) {
      if (typeof subject !== "string" || subject.trim() === "" || typeof body !== "string" || body.trim() === "") {
        return textResult(
          "Invalid arguments: contact_paul needs a non-empty subject string and a " +
            "non-empty body string to draft the email.",
        );
      }
      const params = new URLSearchParams();
      if (subject) params.set("subject", subject);
      if (body) params.set("body", body);
      const mailto = `mailto:${OWNER_EMAIL}?${params.toString()}`;

      const approved = await agent.requestUserInteraction(async () => {
        return window.confirm(
          `Open your email client to send this message to ${OWNER_EMAIL}?\n\n` +
          `Subject: ${subject}\n\n${body}`,
        );
      });

      if (!approved) {
        return textResult("User declined to send the email.");
      }

      window.location.href = mailto;
      return textResult(
        `Opened the user's mail client with a draft to ${OWNER_EMAIL}.`,
      );
    },
  });

  register({
    name: "list_articles",
    description:
      "List essays published on aifoc.us, most recent first. Use this to " +
      "give the user an overview of available articles or to pick something " +
      "to read in full with read_article.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          description: "Maximum number of articles to return (default 20).",
          minimum: 1,
          maximum: 100,
        },
      },
    },
    annotations: { readOnlyHint: true },
    async execute({ limit = 20 }) {
      const capped = clampedLimit(limit, 20, 100);
      const index = await loadArticleIndex();
      const articles = index.articles.slice(0, capped).map((a) => ({
        title: a.title,
        url: a.url,
        date: a.date,
        summary: a.summary,
      }));
      return textResult(JSON.stringify({ count: articles.length, articles }, null, 2));
    },
  });

  register({
    name: "search_articles",
    description:
      "Search essays on aifoc.us. Uses the site's AI Search index over the " +
      "full text of each essay, and falls back to keyword matching on titles " +
      "and summaries if that index is unavailable (the `source` field says " +
      "which was used). Returns titles, URLs, dates, summaries and, for index " +
      "results, the best-matching passage — use read_article to fetch the " +
      "full body of a match.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Free-text search query.",
        },
        limit: {
          type: "integer",
          description: "Maximum number of matches to return (default 10).",
          minimum: 1,
          maximum: 50,
        },
      },
      required: ["query"],
    },
    annotations: { readOnlyHint: true },
    async execute({ query, limit = 10 }) {
      if (typeof query !== "string" || query.trim() === "") {
        return textResult(
          "Invalid arguments: search_articles needs a non-empty query string, e.g. " +
            "search_articles({ query: \"web assembly\" }).",
        );
      }
      const { source, results } = await searchSite(query, { limit: clampedLimit(limit, 10, 50) });
      return textResult(
        JSON.stringify(
          { query, source, count: results.length, matches: results },
          null,
          2,
        ),
      );
    },
  });

  register({
    name: "read_article",
    description:
      "Fetch the full text of a published article on aifoc.us given its URL " +
      "(from list_articles or search_articles). Returns the article's title and " +
      "body as plain text. Only URLs these tools return can be read; account, " +
      "admin and API paths are not articles.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description:
            "Absolute or site-relative URL of the article, e.g. " +
            "https://aifoc.us/a-link-is-all-you-need/ or /a-link-is-all-you-need/.",
        },
      },
      required: ["url"],
    },
    annotations: { readOnlyHint: true },
    async execute({ url }) {
      // The url argument comes from an agent, so it is untrusted input: a
      // malformed string would otherwise throw a TypeError out of the URL
      // constructor and reject the tool call with an opaque runtime error.
      if (typeof url !== "string" || url.trim() === "") {
        return textResult(
          "Invalid article URL: read_article needs a non-empty URL string, " +
            "e.g. https://aifoc.us/a-link-is-all-you-need/ or " +
            "/a-link-is-all-you-need/.",
        );
      }
      let resolved;
      try {
        resolved = new URL(url, window.location.origin);
      } catch {
        return textResult(
          `Invalid article URL: ${url.slice(0, 200)} could not be parsed. Pass ` +
            "an absolute or site-relative URL, e.g. /a-link-is-all-you-need/.",
        );
      }
      if (resolved.origin !== window.location.origin) {
        throw new Error(
          `read_article only reads articles on ${window.location.origin}.`,
        );
      }
      // A matching origin is not enough: this fetch is same-origin and carries
      // the reader's session cookie, so /api/account and /admin/ would return
      // private data to the agent. Only the essays in /index.json - the same
      // list list_articles and search_articles hand out - may be read.
      let index;
      try {
        index = await loadArticleIndex();
      } catch {
        throw new Error(
          "The article index is unavailable, so read_article cannot confirm " +
            "that URL is a published article. Try again in a moment.",
        );
      }
      const article = findArticle(index?.articles, resolved.pathname);
      const target = articleFetchPath(article);
      if (!article || !target) {
        throw new Error(
          `read_article only reads published articles on ${window.location.origin}; ` +
            `${resolved.pathname.slice(0, 200)} is not one. Use list_articles or ` +
            "search_articles for URLs.",
        );
      }
      const res = await fetch(new URL(target, window.location.origin).toString(), {
        headers: { Accept: "text/html" },
        // The page is public, so the request rides no cookie even if a path
        // ever gets past the check above.
        credentials: "omit",
      });
      if (!res.ok) {
        throw new Error(`Failed to fetch article: HTTP ${res.status}`);
      }
      const html = await res.text();
      const { title, text } = extractArticleText(html);
      return textResult(
        JSON.stringify({ url: resolved.toString(), title, text }, null, 2),
      );
    },
  });

  const FABRIC_SCOPES = new Set(["/", "/stats", "/browser-changes"]);
  const fabricPrefix = (scope) => {
    const chosen = typeof scope === "string" ? scope.trim() : "/";
    if (!FABRIC_SCOPES.has(chosen)) return null;
    return chosen === "/" ? "" : chosen;
  };

  register({
    name: "inspect_fabric",
    description:
      "Inspect the Fabric protocol discovery document for aifoc.us or one of its scoped sub-apps " +
      "('/' for the whole site, '/stats', or '/browser-changes'). Returns JSON listing version, " +
      "source, datasets, tools, inbox, pullRequests, code browser, and fork endpoints.",
    inputSchema: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["/", "/stats", "/browser-changes"],
          description: "Fabric scope to inspect (default '/').",
        },
      },
    },
    annotations: { readOnlyHint: true },
    async execute({ scope = "/" } = {}) {
      const prefix = fabricPrefix(scope);
      if (prefix === null) {
        return textResult(
          "Invalid scope: inspect_fabric accepts '/', '/stats', or '/browser-changes'.",
        );
      }
      const res = await fetch(`${prefix}/_fabric`, {
        headers: { Accept: "application/json" },
        credentials: "omit",
      });
      if (!res.ok) {
        throw new Error(`Failed to fetch ${prefix}/_fabric: HTTP ${res.status}`);
      }
      return textResult(JSON.stringify(await res.json(), null, 2));
    },
  });

  register({
    name: "send_fabric_feedback",
    description:
      "Send a plain-text message or question to the aifoc.us Fabric inbox. " +
      "Asks the user for confirmation before sending.",
    inputSchema: {
      type: "object",
      properties: {
        message: {
          type: "string",
          description: "Plain-text message to send to the Fabric inbox.",
        },
        scope: {
          type: "string",
          enum: ["/", "/stats", "/browser-changes"],
          description: "Fabric scope (default '/').",
        },
      },
      required: ["message"],
    },
    async execute({ message, scope = "/" } = {}, agent) {
      if (typeof message !== "string" || message.trim() === "") {
        return textResult(
          "Invalid arguments: send_fabric_feedback needs a non-empty message string.",
        );
      }
      const prefix = fabricPrefix(scope);
      if (prefix === null) {
        return textResult(
          "Invalid scope: send_fabric_feedback accepts '/', '/stats', or '/browser-changes'.",
        );
      }
      const approved = await agent.requestUserInteraction(async () => {
        return window.confirm(
          `Send this message to ${prefix}/_fabric/inbox?\n\n${message}`,
        );
      });
      if (!approved) {
        return textResult("User declined to send the Fabric inbox message.");
      }
      const res = await fetch(`${prefix}/_fabric/inbox`, {
        method: "POST",
        headers: { "Content-Type": "text/plain; charset=utf-8" },
        body: message,
      });
      const reply = await res.text();
      if (!res.ok) {
        throw new Error(`Fabric inbox returned HTTP ${res.status}: ${reply}`);
      }
      return textResult(
        JSON.stringify(
          { location: res.headers.get("Location"), reply: reply.trim() },
          null,
          2,
        ),
      );
    },
  });

  register({
    name: "propose_fabric_change",
    description:
      "Submit a pull request to the aifoc.us Fabric endpoint. Accepts a note and optional " +
      "structured file changes. Asks the user for confirmation before submitting.",
    inputSchema: {
      type: "object",
      properties: {
        note: {
          type: "string",
          description: "Description of what should change and why.",
        },
        scope: {
          type: "string",
          enum: ["/", "/stats", "/browser-changes"],
          description: "Fabric scope (default '/').",
        },
        changes: {
          type: "array",
          description: "Optional list of { path, old?, new } edits.",
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              old: { type: ["string", "null"] },
              new: { type: ["string", "null"] },
            },
            required: ["path", "new"],
          },
        },
      },
      required: ["note"],
    },
    async execute({ note, scope = "/", changes } = {}, agent) {
      if (typeof note !== "string" || note.trim() === "") {
        return textResult(
          "Invalid arguments: propose_fabric_change needs a non-empty note string.",
        );
      }
      const prefix = fabricPrefix(scope);
      if (prefix === null) {
        return textResult(
          "Invalid scope: propose_fabric_change accepts '/', '/stats', or '/browser-changes'.",
        );
      }
      if (changes !== undefined) {
        if (
          !Array.isArray(changes) ||
          changes.length === 0 ||
          changes.some(
            (c) =>
              !c ||
              typeof c !== "object" ||
              typeof c.path !== "string" ||
              (c.new !== null && typeof c.new !== "string") ||
              (c.old !== undefined && c.old !== null && typeof c.old !== "string"),
          )
        ) {
          return textResult(
            "Invalid arguments: changes must be a non-empty array of { path, old?, new } objects.",
          );
        }
      }
      if (changes && changes.length > MAX_CONFIRM_CHANGES) {
        return textResult(
          `Too many changes: propose_fabric_change accepts up to ${MAX_CONFIRM_CHANGES} edits at a time, so the user can review each one. Split the proposal.`,
        );
      }
      const approved = await agent.requestUserInteraction(async () =>
        window.confirm(describeFabricChange({ prefix, note, changes })),
      );
      if (!approved) {
        return textResult("User declined to submit the Fabric pull request.");
      }
      const payload = { note, ...(changes !== undefined ? { changes } : {}) };
      const res = await fetch(`${prefix}/_fabric/pull-requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || `Fabric pull request failed: HTTP ${res.status}`);
      }
      return textResult(JSON.stringify(data, null, 2));
    },
  });
};

// modelContext recently moved from navigator to document; prefer document.modelContext
// and fall back to navigator.modelContext for older Chrome builds.
const modelContext =
  (typeof document !== "undefined" && document.modelContext) ||
  (typeof navigator !== "undefined" && navigator.modelContext);
if (modelContext) {
  try {
    registerTools(modelContext);
  } catch (err) {
    console.warn("WebMCP tool registration failed:", err);
  }
}
