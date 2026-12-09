export function initPulseCadence({ mode = "declarative", proxy = null } = {}) {
  const bHr = document.getElementById("b-hr");
  const bHap = document.getElementById("b-hap");
  const bThm = document.getElementById("b-thm");
  const notice = document.getElementById("fallback-notice");
  const fallbackCli = document.getElementById("fallback-cli");
  if (location.origin && location.origin !== "null") {
    fallbackCli.textContent = `node src/cli.js --mock --auto-grant --target-url=${location.origin}${location.pathname} --allow-origin=${location.origin}`;
  }

  const isProxyMode = mode === "window-api";
  const hasApiProxy = Boolean(isProxyMode && proxy?.hasProxy);

  function describeDeclState(target) {
    if (typeof target === "undefined") return { mounted: false, text: "missing", cls: "badge miss" };
    if (target?.__isLazySpecProxy) {
      const st = target.__specState?.();
      if (st?.materialized) return { mounted: true, text: "mounted (lazy)", cls: "badge ok" };
      return { mounted: true, text: "lazy proxy armed", cls: "badge ok" };
    }
    return { mounted: true, text: "mounted", cls: "badge ok" };
  }

  function refreshBadges() {
    if (isProxyMode) {
      bHr.textContent = `window.api.heartRate: ${hasApiProxy ? "proxy active" : "inert"}`;
      bHr.className = `badge ${hasApiProxy ? "ok" : "miss"}`;
      bHap.textContent = `window.api.haptics: ${hasApiProxy ? "proxy active" : "inert"}`;
      bHap.className = `badge ${hasApiProxy ? "ok" : "miss"}`;
      bThm.textContent = `window.api.thermal: ${hasApiProxy ? "proxy active" : "inert"}`;
      bThm.className = `badge ${hasApiProxy ? "ok" : "miss"}`;
      notice.hidden = hasApiProxy;
      return;
    }
    const hr = describeDeclState(navigator.heartRate);
    const hap = describeDeclState(navigator.haptics);
    const thm = describeDeclState(navigator.thermal);
    bHr.textContent = `navigator.heartRate: ${hr.text}`;
    bHr.className = hr.cls;
    bHap.textContent = `navigator.haptics: ${hap.text}`;
    bHap.className = hap.cls;
    bThm.textContent = `navigator.thermal: ${thm.text}`;
    bThm.className = thm.cls;
    notice.hidden = hr.mounted && hap.mounted && thm.mounted;
  }

  refreshBadges();
  window.addEventListener("spec-materialized", refreshBadges);

  const btnStart = document.getElementById("btn-start");
  const btnStop = document.getElementById("btn-stop");
  const btnTap = document.getElementById("btn-tap");
  const btnThermal = document.getElementById("btn-thermal");
  const selMode = document.getElementById("sel-mode");
  const inpThreshold = document.getElementById("inp-threshold");

  const valBpm = document.getElementById("val-bpm");
  const valContact = document.getElementById("val-contact");
  const valZone = document.getElementById("val-zone");
  const valRr = document.getElementById("val-rr");
  const valThermal = document.getElementById("val-thermal");
  const valBatt = document.getElementById("val-batt");
  const valDevice = document.getElementById("val-device");
  const eventLog = document.getElementById("event-log");
  const chart = document.getElementById("bpm-chart");
  const ctx2d = chart.getContext("2d");

  const history = [];
  let abortCtrl = null;
  let streamHandle = null;
  let lastZoneCueAt = 0;

  function logLine(msg) {
    const ts = new Date().toISOString().slice(11, 19);
    const prev = eventLog.textContent ? eventLog.textContent.split("\n").slice(-20) : [];
    prev.push(`[${ts}] ${msg}`);
    eventLog.textContent = prev.join("\n");
  }

  function drawChart() {
    const w = chart.width;
    const h = chart.height;
    ctx2d.clearRect(0, 0, w, h);
    ctx2d.strokeStyle = "#1f2b3d";
    ctx2d.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const y = (h / 4) * i;
      ctx2d.beginPath();
      ctx2d.moveTo(0, y);
      ctx2d.lineTo(w, y);
      ctx2d.stroke();
    }
    if (!history.length) return;
    const threshold = Number(inpThreshold.value || 145);
    const minBpm = 50;
    const maxBpm = Math.max(190, threshold + 20, ...history);
    const thY = h - ((threshold - minBpm) / (maxBpm - minBpm)) * (h - 24) - 12;
    ctx2d.strokeStyle = "rgba(245, 158, 11, 0.55)";
    ctx2d.setLineDash([5, 5]);
    ctx2d.beginPath();
    ctx2d.moveTo(0, thY);
    ctx2d.lineTo(w, thY);
    ctx2d.stroke();
    ctx2d.setLineDash([]);

    ctx2d.strokeStyle = "#ff4d6d";
    ctx2d.lineWidth = 2.5;
    ctx2d.beginPath();
    history.forEach((bpm, idx) => {
      const x = history.length === 1 ? w / 2 : (idx / (history.length - 1)) * (w - 24) + 12;
      const y = h - ((bpm - minBpm) / (maxBpm - minBpm)) * (h - 24) - 12;
      if (idx === 0) ctx2d.moveTo(x, y);
      else ctx2d.lineTo(x, y);
    });
    ctx2d.stroke();
  }

  function classifyZone(bpm) {
    const cap = Number(inpThreshold.value || 145);
    if (bpm >= cap) return "Threshold Peak";
    if (bpm >= cap * 0.85) return "Aerobic Tempo";
    if (bpm >= cap * 0.7) return "Endurance";
    return "Warmup";
  }

  async function triggerHaptic(pattern) {
    if (isProxyMode) {
      return proxy.pulseHaptics(pattern);
    }
    return navigator.haptics.pulse(pattern);
  }

  async function handleReading(detail) {
    const bpm = Number(detail?.bpm || (!isProxyMode ? navigator.heartRate?.bpm : 0) || 0);
    if (!bpm) return;
    valBpm.textContent = `${bpm} BPM`;
    const contact = detail?.sensorContact ?? (!isProxyMode ? navigator.heartRate?.sensorContact : null);
    valContact.textContent = `Sensor contact: ${contact === false ? "not detected" : "locked"}`;
    const rr = Array.isArray(detail?.rrIntervals)
      ? detail.rrIntervals
      : ((!isProxyMode ? navigator.heartRate?.rrIntervals : null) || []);
    valRr.textContent = `RR intervals: ${rr.length ? rr.slice(0, 3).map((v) => `${Math.round(v)}ms`).join(", ") : "n/a"}`;
    valDevice.textContent = `Device: ${(!isProxyMode ? navigator.heartRate?.deviceName : null) || detail?.deviceName || "BLE HR Sensor"}`;
    const zone = classifyZone(bpm);
    valZone.textContent = zone;
    history.push(bpm);
    if (history.length > 40) history.shift();
    drawChart();

    const canHaptic = isProxyMode ? hasApiProxy : typeof navigator.haptics !== "undefined";
    if (canHaptic && bpm >= Number(inpThreshold.value || 145) && Date.now() - lastZoneCueAt > 2500) {
      lastZoneCueAt = Date.now();
      try {
        await triggerHaptic("levelChange");
        logLine(`Threshold ${bpm} BPM reached -> triggered haptic levelChange cue`);
      } catch (err) {
        logLine(`Threshold ${bpm} BPM (haptic cue skipped: ${err?.message || err})`);
      }
    }
  }

  if (!isProxyMode && typeof navigator.heartRate !== "undefined") {
    navigator.heartRate.addEventListener("reading", (ev) => {
      handleReading(ev.detail || {});
    });
  }

  async function pollThermal() {
    if (isProxyMode ? !hasApiProxy : typeof navigator.thermal === "undefined") {
      logLine("Thermal capability unavailable in stock browser.");
      return;
    }
    const prevLabel = btnThermal.textContent;
    btnThermal.disabled = true;
    btnThermal.textContent = "Synthesizing...";
    logLine("Requesting thermal snapshot...");
    try {
      const snap = isProxyMode ? await proxy.readThermal() : await navigator.thermal.read();
      const stateText = String(snap?.thermalState || snap?.state || (!isProxyMode ? navigator.thermal?.state : "") || "nominal");
      valThermal.textContent = stateText;
      const pct = snap?.batteryPercent ?? (!isProxyMode ? navigator.thermal?.batteryPercent : null);
      const src = snap?.powerSource || (!isProxyMode ? navigator.thermal?.powerSource : null) || "--";
      valBatt.textContent = `Power: ${src}${pct !== undefined && pct !== null ? ` (${pct}%)` : ""}`;
      logLine(`Thermal snapshot: state=${stateText} power=${src}`);
      refreshBadges();
    } catch (err) {
      logLine(`Thermal error: ${err?.message || err}`);
    } finally {
      btnThermal.disabled = false;
      btnThermal.textContent = prevLabel;
    }
  }

  btnThermal.addEventListener("click", pollThermal);

  btnTap.addEventListener("click", async () => {
    if (isProxyMode ? !hasApiProxy : typeof navigator.haptics === "undefined") {
      logLine("Haptics capability unavailable in stock browser.");
      return;
    }
    const prevLabel = btnTap.textContent;
    btnTap.disabled = true;
    btnTap.textContent = "Synthesizing...";
    logLine("Sending haptic pulse...");
    try {
      const res = await triggerHaptic("alignment");
      logLine(`Haptic pulse("alignment") -> ${JSON.stringify(res)}`);
      refreshBadges();
    } catch (err) {
      logLine(`Haptic error: ${err?.message || err}`);
    } finally {
      btnTap.disabled = false;
      btnTap.textContent = prevLabel;
    }
  });

  btnStart.addEventListener("click", async () => {
    if (isProxyMode ? !hasApiProxy : typeof navigator.heartRate === "undefined") {
      logLine("Cannot start stream: heartRate capability is not mounted.");
      return;
    }
    abortCtrl?.abort();
    abortCtrl = new AbortController();
    btnStart.disabled = true;
    btnStop.disabled = false;
    logLine(`Starting BLE GATT stream (mode=${selMode.value})...`);
    await pollThermal();
    try {
      if (isProxyMode) {
        streamHandle = await proxy.watchHeartRate((reading) => {
          handleReading(reading);
        }, { mode: selMode.value, signal: abortCtrl.signal });
      } else {
        await navigator.heartRate.start({ mode: selMode.value, signal: abortCtrl.signal });
      }
      refreshBadges();
    } catch (err) {
      if (err?.name !== "AbortError") {
        logLine(`Start failed: ${err?.message || err}`);
        btnStart.disabled = false;
        btnStop.disabled = true;
      }
    }
  });

  btnStop.addEventListener("click", () => {
    abortCtrl?.abort();
    try { streamHandle?.stop?.(); } catch {}
    if (!isProxyMode) {
      try { navigator.heartRate?.stop?.(); } catch {}
    }
    btnStart.disabled = false;
    btnStop.disabled = true;
    logLine("Stopped heart-rate telemetry stream.");
  });

  drawChart();
}
