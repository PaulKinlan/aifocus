export function initFrameGovernor({ mode = "declarative", methodLabel = "lazy", proxy = null } = {}) {
  const TIERS = {
    nominal: { count: 220, fps: 60, color: "#22d3ee" },
    fair: { count: 140, fps: 45, color: "#34d399" },
    serious: { count: 65, fps: 30, color: "#f59e0b" },
    critical: { count: 20, fps: 15, color: "#ef4444" },
  };

  const isProxyMode = mode === "window-api";
  const hasObs = isProxyMode ? Boolean(proxy?.hasProxy) : typeof window.PressureObserver === "function";

  document.getElementById("stock-banner").hidden = hasObs;
  if (location.origin && location.origin !== "null") {
    document.getElementById("cli-example").textContent =
      `node src/cli.js --mock --auto-grant --target-url=${location.origin}${location.pathname} --allow-origin=${location.origin}`;
  }

  const proxyStateEl = document.getElementById("proxy-state");
  const sPressure = document.getElementById("s-pressure");
  const sParticles = document.getElementById("s-particles");
  const sFps = document.getElementById("s-fps");
  const sLazy = document.getElementById("s-lazy");
  const logOut = document.getElementById("log-out");

  const btnObserve = document.getElementById("btn-observe");
  const btnRecords = document.getElementById("btn-records");
  const btnDisconnect = document.getElementById("btn-disconnect");

  const inspectProxy = () => {
    try {
      return Boolean(window.PressureObserver?.__isLazySpecProxy) || typeof window.__specLazyTraps === "object";
    } catch {
      return false;
    }
  };

  function refreshBadges() {
    if (isProxyMode) {
      proxyStateEl.textContent = hasObs ? "window.api Proxy Active" : "window.api Absent (Stock)";
      sLazy.textContent = hasObs ? "window.api Proxy" : "Simulation only";
      return;
    }
    proxyStateEl.textContent = hasObs ? "window.PressureObserver present" : "PressureObserver absent (stock)";
    if (!hasObs) {
      sLazy.textContent = "Simulation only";
    } else if (inspectProxy()) {
      const st = window.PressureObserver?.__specState?.();
      sLazy.textContent = st?.materialized ? "Materialized via observe()" : "Lazy Proxy armed";
    } else {
      sLazy.textContent = `Mounted (${methodLabel})`;
    }
  }

  refreshBadges();
  window.addEventListener("spec-materialized", refreshBadges);

  function logMsg(line) {
    const ts = new Date().toISOString().slice(11, 19);
    const lines = logOut.textContent ? logOut.textContent.split("\n").slice(-16) : [];
    lines.push(`[${ts}] ${line}`);
    logOut.textContent = lines.join("\n");
  }

  let currentTier = "nominal";
  let observer = null;
  let proxyHandle = null;
  let proxyCtrl = null;
  let proxyRecords = [];

  function applyTier(tierName) {
    currentTier = TIERS[tierName] ? tierName : "nominal";
    const cfg = TIERS[currentTier];
    sPressure.textContent = currentTier;
    sPressure.style.color = cfg.color;
    sParticles.textContent = String(cfg.count);
    sFps.textContent = `${cfg.fps} fps`;
  }

  for (const btn of document.querySelectorAll("[data-tier]")) {
    btn.addEventListener("click", () => {
      applyTier(btn.dataset.tier);
      logMsg(`Manual budget override -> ${currentTier}`);
    });
  }

  btnObserve.addEventListener("click", async () => {
    if (isProxyMode) {
      if (!hasObs) {
        logMsg("window.api is undefined in stock Chrome.");
        return;
      }
      btnObserve.disabled = true;
      sLazy.textContent = "Synthesizing...";
      logMsg("Calling window.api.computePressure.watch()...");
      proxyCtrl?.abort();
      proxyCtrl = new AbortController();
      proxyRecords = [];
      try {
        proxyHandle = await proxy.watchPressure((snap) => {
          const state = snap?.thermalState || snap?.state || "nominal";
          const rec = { source: "cpu", state, time: Math.round(performance.now()) };
          proxyRecords.push(rec);
          if (proxyRecords.length > 20) proxyRecords.shift();
          applyTier(state);
          logMsg(`ProxyRecord: source=cpu state=${state} (${snap?.recommendation || "auto"})`);
        }, { intervalMs: 1000, signal: proxyCtrl.signal });
        sLazy.textContent = "window.api Live";
        proxyStateEl.textContent = "Compute Pressure Proxy Live";
        btnRecords.disabled = false;
        btnDisconnect.disabled = false;
      } catch (err) {
        logMsg(`watch() error: ${err?.message || err}`);
        btnObserve.disabled = false;
        refreshBadges();
      }
      return;
    }

    if (typeof window.PressureObserver !== "function") {
      logMsg("window.PressureObserver is not present in stock Chrome.");
      return;
    }
    btnObserve.disabled = true;
    sLazy.textContent = "Synthesizing...";
    logMsg("Constructing PressureObserver & calling observe('cpu')...");
    try {
      observer = new window.PressureObserver((records) => {
        const latest = records?.[records.length - 1];
        if (latest?.state) {
          applyTier(latest.state);
          logMsg(`PressureRecord: source=${latest.source} state=${latest.state}`);
        }
      });
      await observer.observe("cpu", { sampleInterval: 1000 });
      sLazy.textContent = inspectProxy() ? "Materialized via observe()" : `Active (${methodLabel})`;
      proxyStateEl.textContent = "Compute Pressure Live";
      btnRecords.disabled = false;
      btnDisconnect.disabled = false;
    } catch (err) {
      logMsg(`observe() error: ${err?.message || err}`);
      btnObserve.disabled = false;
      refreshBadges();
    }
  });

  btnRecords.addEventListener("click", () => {
    if (isProxyMode) {
      const out = proxyRecords.splice(0, proxyRecords.length);
      logMsg(`takeRecords() -> ${JSON.stringify(out)}`);
      return;
    }
    if (!observer) return;
    const recs = observer.takeRecords();
    logMsg(`takeRecords() -> ${JSON.stringify(recs)}`);
  });

  btnDisconnect.addEventListener("click", () => {
    if (isProxyMode) {
      proxyCtrl?.abort();
      try { proxyHandle?.stop?.(); } catch {}
      btnObserve.disabled = false;
      btnRecords.disabled = true;
      btnDisconnect.disabled = true;
      refreshBadges();
      logMsg("Disconnected window.api.computePressure stream.");
      return;
    }
    try { observer?.disconnect(); } catch {}
    btnObserve.disabled = false;
    btnRecords.disabled = true;
    btnDisconnect.disabled = true;
    refreshBadges();
    logMsg("Disconnected PressureObserver.");
  });

  // Particle field governed by currentTier
  const canvas = document.getElementById("frame-canvas");
  const c = canvas.getContext("2d");
  const particles = Array.from({ length: 240 }, () => ({
    x: Math.random() * canvas.width,
    y: Math.random() * canvas.height,
    vx: (Math.random() - 0.5) * 2.2,
    vy: (Math.random() - 0.5) * 2.2,
    r: 1.8 + Math.random() * 2.2,
  }));

  let lastDraw = 0;
  function tick(now) {
    const cfg = TIERS[currentTier];
    const minInterval = 1000 / cfg.fps;
    if (now - lastDraw >= minInterval) {
      lastDraw = now;
      c.fillStyle = "rgba(4, 11, 18, 0.35)";
      c.fillRect(0, 0, canvas.width, canvas.height);
      c.fillStyle = cfg.color;
      for (let i = 0; i < cfg.count; i++) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0 || p.x > canvas.width) p.vx *= -1;
        if (p.y < 0 || p.y > canvas.height) p.vy *= -1;
        c.beginPath();
        c.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        c.fill();
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}
