const ROUTER_ORIGIN = "https://llmchannel.dev";
const DEMO_ORIGIN = "https://port-authority.dev";
const BUDGET = { chat: 10, pi: 20 };
const DEMO_URLS = {
  chat: `${DEMO_ORIGIN}/chat/embed/`,
  pi: `${DEMO_ORIGIN}/pi/embed/`,
};

const root = document.getElementById("pa-inline-demos");

if (root) {
  const statusDot = document.getElementById("pa-embed-dot");
  const statusEl = document.getElementById("pa-embed-status");
  const budgetEl = document.getElementById("pa-embed-budget");
  const chooseBtn = document.getElementById("pa-embed-choose");
  const relendBtn = document.getElementById("pa-embed-relend");
  const forgetBtn = document.getElementById("pa-embed-forget");
  const noticeEl = document.getElementById("pa-embed-notice");

  const tabs = [
    document.getElementById("pa-tab-chat"),
    document.getElementById("pa-tab-pi"),
  ];
  const panels = {
    chat: document.getElementById("pa-panel-chat"),
    pi: document.getElementById("pa-panel-pi"),
  };
  const frames = {
    chat: document.getElementById("pa-frame-chat"),
    pi: document.getElementById("pa-frame-pi"),
  };
  const readyFrames = { chat: false, pi: false };
  const lastLentSig = { chat: "", pi: "" };

  let noticeTimer = 0;
  let attentionTimer = 0;

  function showNotice(text) {
    window.clearTimeout(noticeTimer);
    if (!text) {
      noticeEl.textContent = "";
      noticeEl.hidden = true;
      return;
    }
    noticeEl.textContent = text;
    noticeEl.hidden = false;
    noticeTimer = window.setTimeout(() => {
      noticeEl.hidden = true;
    }, 8000);
  }

  function highlightControl(btn) {
    if (!btn || btn.hidden) return;
    window.clearTimeout(attentionTimer);
    chooseBtn.classList.remove("is-attention");
    relendBtn.classList.remove("is-attention");
    btn.classList.add("is-attention");
    btn.focus({ preventScroll: false });
    attentionTimer = window.setTimeout(() => {
      btn.classList.remove("is-attention");
    }, 1800);
  }

  function selectTab(nextApp, { moveFocus = false } = {}) {
    for (const tab of tabs) {
      const app = tab.dataset.app;
      const active = app === nextApp;
      tab.setAttribute("aria-selected", active ? "true" : "false");
      tab.tabIndex = active ? 0 : -1;
      panels[app].hidden = !active;
      if (active && moveFocus) tab.focus();
    }
    if (nextApp === "pi" && frames.pi && !frames.pi.getAttribute("src")) {
      frames.pi.setAttribute("src", DEMO_URLS.pi);
    }
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => selectTab(tab.dataset.app));
    tab.addEventListener("keydown", (event) => {
      const idx = tabs.indexOf(tab);
      if (idx < 0) return;
      let nextIdx = -1;
      if (event.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
      else if (event.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") nextIdx = 0;
      else if (event.key === "End") nextIdx = tabs.length - 1;
      if (nextIdx < 0) return;
      event.preventDefault();
      selectTab(tabs[nextIdx].dataset.app, { moveFocus: true });
    });
  }

  function createRouterChannel() {
    let port = null;
    let current = { ready: false };
    let count = 0;
    const waiting = new Map();
    const changed = new Set();
    let resolveStarted;
    const started = new Promise((resolve) => {
      resolveStarted = resolve;
    });
    const notify = () => {
      for (const fn of changed) fn(api);
    };

    function detach(quiet = false) {
      if (!port) return;
      try {
        port.close();
      } catch {
        // port already closed
      }
      port = null;
      current = { ready: false };
      const err = new Error("The router connection closed.");
      err.code = "closed";
      for (const entry of waiting.values()) entry.reject(err);
      waiting.clear();
      if (!quiet) notify();
    }

    function attach(nextPort) {
      detach(true);
      port = nextPort;
      port.onmessage = (event) => {
        if (port !== nextPort) return;
        const message = event.data || {};
        if (message.t === "state") {
          current = message;
          resolveStarted();
          notify();
        } else if (message.t === "lent" && waiting.has(message.n)) {
          waiting.get(message.n).resolve(event.ports[0]);
          waiting.delete(message.n);
        }
      };
      port.postMessage({ t: "state" });
    }

    const api = {
      get ready() {
        return !!current.ready;
      },
      get hasPort() {
        return !!port;
      },
      get model() {
        return current.model || null;
      },
      get left() {
        return current.left ?? null;
      },
      get expires() {
        return current.expires ?? null;
      },
      started,
      onchange(fn) {
        changed.add(fn);
        return () => changed.delete(fn);
      },
      lend(limits = {}) {
        if (!port) {
          const err = new Error("This page has no active router port yet.");
          err.code = "no-grant";
          return Promise.reject(err);
        }
        const n = ++count;
        return new Promise((resolve, reject) => {
          waiting.set(n, { resolve, reject });
          port.postMessage({ t: "lend", requests: limits.requests, n });
        });
      },
      forget() {
        if (port) port.postMessage({ t: "forget" });
      },
    };

    return { api, attach, detach, begin: () => resolveStarted() };
  }

  function popupFeatures() {
    const w = 460;
    const h = 640;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
    return `popup,width=${w},height=${h},left=${left},top=${top}`;
  }

  let askedCutOff = null;
  function isCutOff() {
    if (!askedCutOff) {
      askedCutOff = fetch(window.location.href, { method: "HEAD", cache: "no-store" }).then(
        (response) => /^\s*same-origin\s*(;|$)/i.test(response.headers.get("cross-origin-opener-policy") || ""),
        () => false,
      );
    }
    return askedCutOff;
  }

  function openHiddenRouterFrame(link) {
    return new Promise((resolve) => {
      const frame = document.createElement("iframe");
      frame.src = `${ROUTER_ORIGIN}/frame.html`;
      frame.hidden = true;
      frame.title = "Port Authority AI router";
      frame.allow = "language-model";
      frame.referrerPolicy = "no-referrer";

      const line = new MessageChannel();
      let settled = false;
      let timer = window.setTimeout(() => finish(false), 10000);

      function finish(ok) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        document.removeEventListener("securitypolicyviolation", onPolicyViolation);
        if (!ok) frame.remove();
        resolve(ok);
      }

      function onMessage(event) {
        if (event.source !== frame.contentWindow || event.origin !== ROUTER_ORIGIN) return;
        if (!event.data || event.data.router !== "frame-ready") return;
        window.clearTimeout(timer);
        link.attach(line.port1);
        link.api.started.then(() => finish(true));
      }

      function onPolicyViolation(event) {
        const dir = event.effectiveDirective || event.violatedDirective || "";
        if (
          event.disposition === "enforce" &&
          String(event.blockedURI).startsWith(ROUTER_ORIGIN) &&
          /^(frame-src|child-src|default-src)/.test(dir)
        ) {
          finish(false);
        }
      }

      window.addEventListener("message", onMessage);
      document.addEventListener("securitypolicyviolation", onPolicyViolation);

      frame.addEventListener("load", () => {
        try {
          frame.contentWindow.postMessage({ router: "hello" }, ROUTER_ORIGIN, [line.port2]);
        } catch {
          finish(false);
          return;
        }
        window.clearTimeout(timer);
        timer = window.setTimeout(() => finish(false), 2500);
      });

      frame.addEventListener("error", () => finish(false));
      document.body.append(frame);
    });
  }

  const link = createRouterChannel();
  const ai = link.api;
  let routerMode = "connecting";
  let chooseImpl = null;

  function modelSignature() {
    if (!ai.ready || !ai.model) return "";
    return [ai.model.id, ai.model.account, ai.model.name, ai.expires ?? ""].join("|");
  }

  async function lendTo(app, { force = false } = {}) {
    const iframe = frames[app];
    if (!iframe || !readyFrames[app] || !ai.hasPort || !ai.ready) return;
    const sig = modelSignature();
    if (!force && lastLentSig[app] === sig) return;
    lastLentSig[app] = sig;
    try {
      const subPort = await ai.lend({ requests: BUDGET[app] });
      iframe.contentWindow.postMessage(
        { t: "ai-port", app, requests: BUDGET[app] },
        DEMO_ORIGIN,
        [subPort],
      );
    } catch (error) {
      lastLentSig[app] = "";
      showNotice(error?.message || "Could not lend a bounded MessagePort to the demo iframe.");
    }
  }

  function renderHostBar() {
    const ready = ai.ready;
    statusDot.classList.toggle("on", ready);
    chooseBtn.classList.toggle("accent", !ready && routerMode !== "homeless");

    if (routerMode === "connecting") {
      statusEl.textContent = "Connecting to router on llmchannel.dev...";
      budgetEl.textContent = "";
      chooseBtn.disabled = true;
      chooseBtn.textContent = "Connect a model";
      relendBtn.hidden = true;
      forgetBtn.hidden = true;
      return;
    }

    if (routerMode === "homeless") {
      statusEl.textContent = "Router unavailable on a non-HTTP(S) or sandboxed origin.";
      budgetEl.textContent = "";
      chooseBtn.disabled = true;
      chooseBtn.textContent = "Unavailable";
      relendBtn.hidden = true;
      forgetBtn.hidden = true;
      return;
    }

    chooseBtn.disabled = false;
    chooseBtn.textContent = ready ? "Switch model" : routerMode === "window" ? "Connect in popup" : "Connect a model";
    relendBtn.hidden = !ready;
    forgetBtn.hidden = !ready;

    if (ready && ai.model) {
      const originHost = window.location.host;
      statusEl.textContent =
        ai.model.id === "builtin"
          ? `Connected on ${originHost} · Built-in browser model`
          : `Connected on ${originHost} · ${ai.model.account} · ${ai.model.name}`;
      const siteLeft = ai.left == null ? "unlimited" : `${ai.left} site req left`;
      budgetEl.textContent = `${siteLeft} · lent caps: Chat ${BUDGET.chat} / Pi ${BUDGET.pi}`;
    } else {
      statusEl.textContent =
        routerMode === "window"
          ? "Router popup fallback ready (keeps popup open while testing)."
          : `No model granted to ${window.location.host} yet.`;
      budgetEl.textContent = `Grants are scoped to ${window.location.origin}; Chat gets ${BUDGET.chat} req and Pi gets ${BUDGET.pi} req via ai.lend().`;
    }
  }

  ai.onchange(() => {
    renderHostBar();
    if (ai.ready) {
      lendTo("chat");
      lendTo("pi");
    } else {
      lastLentSig.chat = "";
      lastLentSig.pi = "";
    }
  });

  window.addEventListener("message", (event) => {
    if (event.origin !== DEMO_ORIGIN || !event.data) return;
    let app = null;
    if (frames.chat && event.source === frames.chat.contentWindow) app = "chat";
    else if (frames.pi && event.source === frames.pi.contentWindow) app = "pi";
    if (!app) return;

    if (event.data.t === "pa-embed-ready") {
      readyFrames[app] = true;
      if (ai.ready) lendTo(app);
    } else if (event.data.t === "pa-embed-needs-model") {
      if (ai.ready && event.data.reason === "limit") {
        showNotice(
          `${app === "pi" ? "Pi" : "Chat"} used its lent ${BUDGET[app]}-request budget. Click Relend ports above to issue a fresh bounded MessagePort.`,
        );
        highlightControl(relendBtn);
      } else {
        showNotice(
          "Connect a model in the host bar above first — this page grants access under its own origin, then lends a bounded MessagePort to the iframe.",
        );
        highlightControl(chooseBtn);
      }
    }
  });

  chooseBtn.addEventListener("click", () => {
    if (chooseImpl) chooseImpl();
  });

  relendBtn.addEventListener("click", () => {
    if (!ai.ready) return;
    lendTo("chat", { force: true });
    lendTo("pi", { force: true });
    showNotice("Issued fresh bounded MessagePorts (10 requests to Chat, 20 requests to Pi).");
  });

  forgetBtn.addEventListener("click", () => {
    ai.forget();
    lastLentSig.chat = "";
    lastLentSig.pi = "";
    showNotice(`Removed the ${window.location.host} router grant.`);
  });

  async function initRouter() {
    renderHostBar();
    const homeless = window.self.origin === "null" || !/^https?:$/.test(window.location.protocol);
    if (homeless) {
      link.begin();
      routerMode = "homeless";
      renderHostBar();
      return;
    }

    const viaFrame = await openHiddenRouterFrame(link);
    if (viaFrame) {
      routerMode = "frame";
      chooseImpl = () => {
        const picker = window.open(`${ROUTER_ORIGIN}/pick.html`, "ai-router-picker", popupFeatures());
        if (!picker) {
          showNotice("Your browser blocked the router popup. Allow popups for this site and click Connect a model again.");
          return;
        }
        const before = modelSignature();
        let done = false;
        const off = ai.onchange(() => {
          if (ai.ready && modelSignature() !== before) {
            done = true;
            off();
            window.clearInterval(timer);
            showNotice("");
          }
        });
        const timer = window.setInterval(async () => {
          if (!picker.closed) return;
          window.clearInterval(timer);
          off();
          if (done || (ai.ready && modelSignature() !== before)) return;
          if (await isCutOff()) {
            showNotice("This page is isolated with Cross-Origin-Opener-Policy: same-origin, severing window.opener.");
          }
        }, 300);
      };
      renderHostBar();
      if (ai.ready) {
        lendTo("chat");
        lendTo("pi");
      }
      return;
    }

    link.begin();
    routerMode = "window";
    let picker = null;
    let watching = 0;
    let heard = false;

    function lostWindow() {
      window.clearInterval(watching);
      picker = null;
      link.detach();
      lastLentSig.chat = "";
      lastLentSig.pi = "";
      const silent = !heard;
      heard = false;
      if (silent) {
        isCutOff().then((cut) => {
          if (cut) showNotice("Cross-Origin-Opener-Policy: same-origin severed window.opener to the router popup.");
        });
      }
      renderHostBar();
    }

    window.addEventListener("message", (event) => {
      if (!picker || event.source !== picker || event.origin !== ROUTER_ORIGIN) return;
      const message = event.data || {};
      if (message.router === "picker-ready") {
        heard = true;
        const line = new MessageChannel();
        picker.postMessage({ router: "hello" }, ROUTER_ORIGIN, [line.port2]);
        link.attach(line.port1);
      } else if (message.router === "picked" && message.ok) {
        showNotice("");
      } else if (message.router === "closing") {
        lostWindow();
      } else if (message.router === "refused") {
        window.clearInterval(watching);
        picker = null;
        heard = false;
        link.detach();
        showNotice("The router window refused this origin.");
        renderHostBar();
      }
    });

    window.addEventListener("pagehide", () => {
      try {
        if (picker && !picker.closed) picker.postMessage({ router: "bye" }, ROUTER_ORIGIN);
      } catch {
        // popup already gone
      }
    });

    chooseImpl = () => {
      if (picker && !picker.closed) {
        picker.postMessage({ router: "choose" }, ROUTER_ORIGIN);
        try {
          picker.focus();
        } catch {
          // ignore focus denial
        }
        return;
      }
      picker = window.open(`${ROUTER_ORIGIN}/pick.html#window`, "ai-router-picker", popupFeatures());
      if (!picker) {
        picker = null;
        showNotice("Your browser blocked the router popup. Allow popups for this site and click Connect in popup again.");
        return;
      }
      heard = false;
      window.clearInterval(watching);
      watching = window.setInterval(() => {
        if (picker && picker.closed) lostWindow();
      }, 300);
    };

    renderHostBar();
  }

  initRouter();
}
