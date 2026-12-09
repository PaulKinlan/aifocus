export function initLumenFolio({ mode = "declarative", proxy = null } = {}) {
  const isProxyMode = mode === "window-api";
  const hasLight = isProxyMode ? Boolean(proxy?.hasProxy) : typeof navigator.ambientLight !== "undefined";

  document.getElementById("stock-notice").hidden = hasLight;
  if (location.origin && location.origin !== "null") {
    document.getElementById("cli-cmd").textContent =
      `node src/cli.js --mock --auto-grant --target-url=${location.origin}${location.pathname} --allow-origin=${location.origin}`;
  }

  const tMount = document.getElementById("t-mount");
  const tLux = document.getElementById("t-lux");
  const tBucket = document.getElementById("t-bucket");
  const tBright = document.getElementById("t-bright");
  const btnRead = document.getElementById("btn-read");
  const btnWatch = document.getElementById("btn-watch");
  const btnStop = document.getElementById("btn-stop");

  function refreshApiLabel() {
    if (isProxyMode) {
      tMount.textContent = hasLight
        ? "API: window.api.ambientLight proxy active"
        : "API: stock browser (manual fallback)";
      return;
    }
    if (!hasLight) {
      tMount.textContent = "API: stock browser (manual fallback)";
    } else if (navigator.ambientLight?.__isLazySpecProxy && !navigator.ambientLight.__specState?.()?.materialized) {
      tMount.textContent = "API: navigator.ambientLight lazy proxy armed";
    } else {
      tMount.textContent = "API: navigator.ambientLight mounted";
    }
  }

  refreshApiLabel();
  window.addEventListener("spec-materialized", refreshApiLabel);

  if (!hasLight) {
    btnRead.disabled = true;
    btnWatch.disabled = true;
  }

  let watchCtrl = null;
  let streamHandle = null;

  function applyReading(data) {
    const level = String(data?.level || "indoor");
    const allowed = new Set(["dark", "dim", "indoor", "bright", "sunlight"]);
    const bucket = allowed.has(level) ? level : "indoor";
    document.body.setAttribute("data-bucket", bucket);
    tBucket.textContent = `Bucket: ${bucket}`;
    if (data?.illuminance !== undefined) {
      tLux.textContent = `Illuminance: ${data.illuminance} lux`;
    }
    if (data?.brightnessStep !== undefined) {
      tBright.textContent = `Brightness Step: ${data.brightnessStep}`;
    }
  }

  const bucketPresetLux = { dark: 5, dim: 30, indoor: 180, bright: 650, sunlight: 2500 };
  for (const b of document.querySelectorAll("[data-manual]")) {
    b.addEventListener("click", () => {
      const level = b.dataset.manual;
      applyReading({ level, illuminance: bucketPresetLux[level], brightnessStep: level === "dark" ? 0.2 : 0.7 });
    });
  }

  if (!isProxyMode && hasLight) {
    navigator.ambientLight.addEventListener("reading", (ev) => applyReading(ev.detail || navigator.ambientLight));
    navigator.ambientLight.addEventListener("change", (ev) => applyReading(ev.detail || navigator.ambientLight));
  }

  btnRead.addEventListener("click", async () => {
    if (!hasLight) return;
    const prevLabel = btnRead.textContent;
    btnRead.disabled = true;
    btnRead.textContent = "Synthesizing...";
    tMount.textContent = "Reading / synthesizing ambientLight...";
    try {
      const snap = isProxyMode ? await proxy.readAmbientLight() : await navigator.ambientLight.read();
      applyReading(snap);
      refreshApiLabel();
    } catch (err) {
      tMount.textContent = `Read error: ${err?.message || err}`;
    } finally {
      btnRead.disabled = !hasLight;
      btnRead.textContent = prevLabel;
    }
  });

  btnWatch.addEventListener("click", async () => {
    if (!hasLight) return;
    watchCtrl?.abort();
    watchCtrl = new AbortController();
    btnWatch.disabled = true;
    btnStop.disabled = false;
    tMount.textContent = "Starting / synthesizing ambientLight watch...";
    try {
      if (isProxyMode) {
        streamHandle = await proxy.watchAmbientLight(applyReading, { intervalMs: 1200, signal: watchCtrl.signal });
      } else {
        await navigator.ambientLight.start({ intervalMs: 1200, signal: watchCtrl.signal });
      }
      refreshApiLabel();
    } catch (err) {
      if (err?.name !== "AbortError") {
        tMount.textContent = `Watch error: ${err?.message || err}`;
      }
      btnWatch.disabled = false;
      btnStop.disabled = true;
    }
  });

  btnStop.addEventListener("click", () => {
    watchCtrl?.abort();
    try { streamHandle?.stop?.(); } catch {}
    if (!isProxyMode) {
      try { navigator.ambientLight?.stop?.(); } catch {}
    }
    btnWatch.disabled = false;
    btnStop.disabled = true;
  });
}
