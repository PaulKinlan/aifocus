import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { processHtmlDocument } from "./pipeline.js";

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean);

export function findChromeExecutable() {
  for (const candidate of CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const CLIENT_RPC_SHIM = `(() => {
  if (window.__specRuntimeCall) return;
  let nextId = 1;
  const pending = new Map();
  const subs = new Map();

  Object.defineProperty(window, "__specHostDeliver", {
    configurable: true,
    value: (msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.kind === "res") {
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        if (msg.error) {
          const e = msg.errorCode === "TypeError" ? new TypeError(msg.error) : new Error(msg.error);
          if (msg.errorCode) e.name = msg.errorCode;
          entry.reject(e);
        } else {
          entry.resolve(msg.result);
        }
      } else if (msg.kind === "event") {
        const cb = subs.get(msg.subId);
        if (cb) {
          try { cb(msg.payload); } catch {}
        }
      }
    },
  });

  Object.defineProperty(window, "__specRuntimeCall", {
    configurable: true,
    value: (transport, method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        window.__specHostRpc(JSON.stringify({ kind: "call", id, transport, method, params }));
      }),
  });

  Object.defineProperty(window, "__specRuntimeSubscribe", {
    configurable: true,
    value: (transport, method, params = {}, onEvent) => {
      const subId = "sub-" + nextId++;
      subs.set(subId, onEvent);
      window.__specHostRpc(JSON.stringify({ kind: "subscribe", subId, transport, method, params }));
      return () => {
        subs.delete(subId);
        window.__specHostRpc(JSON.stringify({ kind: "unsubscribe", subId }));
      };
    },
  });
})();`;

export async function launchSpecBrowser({
  origin,
  startUrl,
  router,
  llmOptions = {},
  useCache = true,
  onProvenance,
  onLog = console.log,
} = {}) {
  const executablePath = findChromeExecutable();
  if (!executablePath) {
    throw new Error("Could not locate Chrome or Chromium executable. Set CHROME_PATH=/path/to/Chrome.");
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-runtime-chrome-"));
  const browser = await puppeteer.launch({
    executablePath,
    headless: false,
    pipe: true,
    userDataDir,
    defaultViewport: null,
    args: ["--no-first-run", "--no-default-browser-check"],
  });

  const attachedPages = new WeakSet();

  async function attachPage(page) {
    if (!page || attachedPages.has(page)) return;
    attachedPages.add(page);

    const client = await page.createCDPSession();
    const contexts = new Map();
    const pageSubIds = new Set();

    await client.send("Runtime.enable");
    await client.send("Page.enable");
    await client.send("Runtime.addBinding", { name: "__specHostRpc" });
    await client.send("Page.addScriptToEvaluateOnNewDocument", { source: CLIENT_RPC_SHIM });
    await client.send("Fetch.enable", {
      patterns: [{ urlPattern: `${origin}/*`, requestStage: "Response" }],
    });

    client.on("Runtime.executionContextCreated", ({ context }) => {
      if (context?.id) contexts.set(context.id, context.origin || "");
    });
    client.on("Runtime.executionContextDestroyed", ({ executionContextId }) => {
      contexts.delete(executionContextId);
    });
    client.on("Runtime.executionContextsCleared", () => {
      contexts.clear();
      for (const id of pageSubIds) {
        router.unsubscribe(id);
        pageSubIds.delete(id);
      }
    });

    const deliver = async (executionContextId, payload) => {
      try {
        await client.send("Runtime.evaluate", {
          expression: `window.__specHostDeliver(${JSON.stringify(payload)})`,
          executionContextId,
        });
      } catch {
        // Execution context closed before delivery.
      }
    };

    client.on("Runtime.bindingCalled", async ({ name, payload, executionContextId }) => {
      if (name !== "__specHostRpc") return;
      let msg;
      try {
        msg = JSON.parse(payload);
      } catch {
        return;
      }
      const callerOrigin = contexts.get(executionContextId) || page.url();

      if (msg.kind === "call") {
        try {
          const result = await router.call(callerOrigin, msg.transport, msg.method, msg.params || {});
          await deliver(executionContextId, { kind: "res", id: msg.id, result });
        } catch (err) {
          await deliver(executionContextId, {
            kind: "res",
            id: msg.id,
            error: String(err?.message || err),
            errorCode: err instanceof TypeError ? "TypeError" : err?.code || "Error",
          });
        }
      } else if (msg.kind === "subscribe") {
        const subId = `${executionContextId}:${msg.subId}`;
        try {
          pageSubIds.add(subId);
          await router.subscribe(callerOrigin, subId, msg.transport, msg.method, msg.params || {}, (evtPayload) => {
            deliver(executionContextId, { kind: "event", subId: msg.subId, payload: evtPayload });
          });
        } catch (err) {
          pageSubIds.delete(subId);
          await deliver(executionContextId, {
            kind: "event",
            subId: msg.subId,
            payload: { event: "error", message: String(err?.message || err) },
          });
        }
      } else if (msg.kind === "unsubscribe") {
        const subId = `${executionContextId}:${msg.subId}`;
        pageSubIds.delete(subId);
        router.unsubscribe(subId);
      }
    });

    client.on("Fetch.requestPaused", async (ev) => {
      const { requestId, request, responseStatusCode, responseHeaders = [] } = ev;
      try {
        const ctHeader = responseHeaders.find((h) => h.name.toLowerCase() === "content-type")?.value || "";
        if (!responseStatusCode || !ctHeader.toLowerCase().includes("text/html")) {
          await client.send("Fetch.continueResponse", { requestId });
          return;
        }

        const bodyRes = await client.send("Fetch.getResponseBody", { requestId });
        const rawHtml = bodyRes.base64Encoded
          ? Buffer.from(bodyRes.body, "base64").toString("utf8")
          : bodyRes.body;

        const out = await processHtmlDocument({
          html: rawHtml,
          url: request.url,
          fetchSpec: async (specUrl) => {
            const r = await fetch(specUrl);
            if (!r.ok) throw new Error(`HTTP ${r.status} fetching ${specUrl}`);
            return r.text();
          },
          router,
          llmOptions,
          useCache,
        });

        for (const art of out.artifacts) {
          if (onProvenance) onProvenance(request.url, art);
          onLog(
            `[spec-runtime] ${art.mount} (${art.transport}/${art.format}) -> ${art.provider}/${art.model} cached=${art.cached} assertions=${art.verification?.passed || 0} (${art.resolveMs}ms)`,
          );
        }

        const headers = responseHeaders.filter((h) => h.name.toLowerCase() !== "content-length");
        await client.send("Fetch.fulfillRequest", {
          requestId,
          responseCode: responseStatusCode,
          responseHeaders: headers,
          body: Buffer.from(out.html, "utf8").toString("base64"),
        });
      } catch (err) {
        onLog(`[spec-runtime] intercept error on ${request.url}: ${err?.message || err}`);
        try {
          await client.send("Fetch.continueResponse", { requestId });
        } catch {}
      }
    });

    page.on("close", () => {
      for (const id of pageSubIds) router.unsubscribe(id);
      pageSubIds.clear();
    });
  }

  browser.on("targetcreated", async (target) => {
    if (target.type() === "page") {
      try {
        await attachPage(await target.page());
      } catch {}
    }
  });

  const pages = await browser.pages();
  const mainPage = pages[0] || (await browser.newPage());
  await attachPage(mainPage);
  await mainPage.goto(startUrl, { waitUntil: "domcontentloaded" });

  return {
    browser,
    cleanup: async () => {
      router.closeAll();
      try { await browser.close(); } catch {}
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    },
  };
}
