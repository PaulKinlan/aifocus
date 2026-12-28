// Sends uncaught script errors, and which WebMCP tools an agent called, to
// /api/reports in the shape the Reporting API uses. Browsers report policy
// violations and crashes there by themselves; they have no report for an
// ordinary script error.

const MAX_PER_PAGE = 10;
const seen = new Set();

export function sendReport(type, body) {
  if (typeof navigator === "undefined" || typeof navigator.sendBeacon !== "function") return;
  const key = `${type} ${body.message ?? body.tool} ${body.sourceFile ?? ""}:${body.lineNumber ?? ""}`;
  // The same error in a loop is one problem; two calls to a tool are two calls.
  if (seen.size >= MAX_PER_PAGE || (type === "js-error" && seen.has(key))) return;
  seen.add(type === "js-error" ? key : `${key} ${seen.size}`);
  const url = `${location.origin}${location.pathname}`;
  navigator.sendBeacon("/api/reports", new Blob([JSON.stringify([{ type, url, body }])], { type: "application/json" }));
}

export function watchErrors(target = window) {
  target.addEventListener("error", (event) => {
    // A script from another origin reports only "Script error.", with no file.
    if (!event.message || (!event.filename && !event.error)) return;
    sendReport("js-error", {
      message: event.message,
      sourceFile: event.filename,
      lineNumber: event.lineno,
      stack: event.error?.stack,
    });
  });
  target.addEventListener("unhandledrejection", ({ reason }) => {
    // Leaving a page cancels its requests, which is not a fault.
    if (reason?.name === "AbortError") return;
    sendReport("js-error", { message: `Unhandled rejection: ${reason?.message ?? reason}`, stack: reason?.stack });
  });
}

// Wraps a WebMCP tool so that each call reports its name, result and duration.
// The arguments and the answer are never sent.
export function reportCalls(tool) {
  return {
    ...tool,
    async execute(...args) {
      const started = Date.now();
      const done = (outcome) => sendReport("webmcp-call", { tool: tool.name, outcome, ms: Date.now() - started });
      try {
        const result = await tool.execute(...args);
        const text = String(result?.content?.[0]?.text ?? "");
        done(/^Invalid|^Too many/.test(text) ? "invalid" : /^User declined/.test(text) ? "declined" : "ok");
        return result;
      } catch (err) {
        done("error");
        throw err;
      }
    },
  };
}
