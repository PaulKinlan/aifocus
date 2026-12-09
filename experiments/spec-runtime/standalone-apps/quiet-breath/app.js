export function initQuietBreath({ mode = "declarative", methodLabel = "prose", proxy = null } = {}) {
  const PATTERNS = {
    coherent: [
      { name: "Inhale", sec: 5.5, scale: 1.75, haptic: "alignment" },
      { name: "Exhale", sec: 5.5, scale: 0.9, haptic: "levelChange" },
    ],
    box: [
      { name: "Inhale", sec: 4, scale: 1.75, haptic: "alignment" },
      { name: "Hold", sec: 4, scale: 1.75, haptic: "generic" },
      { name: "Exhale", sec: 4, scale: 0.9, haptic: "levelChange" },
      { name: "Hold", sec: 4, scale: 0.9, haptic: "generic" },
    ],
    relax: [
      { name: "Inhale", sec: 4, scale: 1.75, haptic: "alignment" },
      { name: "Hold", sec: 7, scale: 1.75, haptic: "generic" },
      { name: "Exhale", sec: 8, scale: 0.9, haptic: "levelChange" },
    ],
  };

  const isProxyMode = mode === "window-api";
  const hasApiProxy = Boolean(isProxyMode && proxy?.hasProxy);

  const hapticStateEl = document.getElementById("haptic-state");
  const hrStateEl = document.getElementById("hr-state");
  const fallbackNotice = document.getElementById("prose-fallback");
  if (location.origin && location.origin !== "null") {
    document.getElementById("cli-tip").textContent =
      `node src/cli.js --mock --auto-grant --target-url=${location.origin}${location.pathname} --allow-origin=${location.origin}`;
  }

  function refreshStateLabels() {
    if (isProxyMode) {
      fallbackNotice.hidden = hasApiProxy;
      hapticStateEl.textContent = hasApiProxy ? "window.api Proxy active" : "Visual only (stock)";
      hrStateEl.textContent = hasApiProxy ? "window.api Proxy active" : "Sensor inert";
      return;
    }
    const hasHap = typeof navigator.haptics !== "undefined";
    const hasHr = typeof navigator.heartRate !== "undefined";
    fallbackNotice.hidden = hasHap && hasHr;
    hapticStateEl.textContent = !hasHap
      ? "Visual only"
      : navigator.haptics?.__isLazySpecProxy && !navigator.haptics.__specState?.()?.materialized
        ? "Lazy Proxy armed"
        : `Mounted (${methodLabel})`;
    hrStateEl.textContent = !hasHr
      ? "Sensor inert"
      : navigator.heartRate?.__isLazySpecProxy && !navigator.heartRate.__specState?.()?.materialized
        ? "Lazy Proxy armed"
        : "Mounted (awaiting start)";
  }

  refreshStateLabels();
  window.addEventListener("spec-materialized", refreshStateLabels);

  const ringEl = document.getElementById("breath-ring");
  const phaseEl = document.getElementById("phase-label");
  const timerEl = document.getElementById("timer-readout");
  const statusEl = document.getElementById("session-status");
  const cadenceSel = document.getElementById("cadence-select");
  const btnToggle = document.getElementById("btn-toggle");
  const btnCue = document.getElementById("btn-cue");

  let running = false;
  let rafId = 0;
  let hrCtrl = null;
  let hrStreamHandle = null;
  let baselineBpm = null;
  let cycleCount = 0;
  let stepIndex = 0;
  let stepStartedAt = 0;

  function onBpmSample(bpm) {
    if (!bpm) return;
    if (baselineBpm === null) baselineBpm = bpm;
    const delta = bpm - baselineBpm;
    const sign = delta > 0 ? `+${delta}` : `${delta}`;
    hrStateEl.textContent = `${bpm} BPM (${sign} vs ${baselineBpm})`;
  }

  if (!isProxyMode && typeof navigator.heartRate !== "undefined") {
    navigator.heartRate.addEventListener("reading", (ev) => {
      const bpm = ev.detail?.bpm ?? navigator.heartRate.bpm;
      onBpmSample(bpm);
    });
  }

  async function cuePhase(patternName) {
    if (isProxyMode ? !hasApiProxy : typeof navigator.haptics === "undefined") return;
    hapticStateEl.textContent = "Synthesizing haptic cue...";
    try {
      if (isProxyMode) {
        await proxy.pulseHaptics(patternName);
      } else {
        await navigator.haptics.pulse(patternName);
      }
      hapticStateEl.textContent = `Cued: ${patternName}`;
    } catch (err) {
      hapticStateEl.textContent = `Visual cue (${err?.name || "skipped"})`;
    }
  }

  function frameLoop(now) {
    if (!running) return;
    const seq = PATTERNS[cadenceSel.value] || PATTERNS.coherent;
    const step = seq[stepIndex % seq.length];
    const elapsedSec = (now - stepStartedAt) / 1000;
    const remaining = Math.max(0, step.sec - elapsedSec);

    phaseEl.textContent = step.name;
    timerEl.textContent = `Cycle ${cycleCount + 1} · ${remaining.toFixed(1)}s remaining`;

    const prevStep = seq[(stepIndex - 1 + seq.length) % seq.length];
    const t = Math.min(1, elapsedSec / step.sec);
    const s0 = stepIndex === 0 && cycleCount === 0 ? 1.0 : prevStep.scale;
    const scale = s0 + (step.scale - s0) * t;
    ringEl.style.transform = `scale(${scale.toFixed(3)})`;

    if (elapsedSec >= step.sec) {
      stepIndex += 1;
      if (stepIndex >= seq.length) {
        stepIndex = 0;
        cycleCount += 1;
      }
      stepStartedAt = now;
      const nextStep = seq[stepIndex];
      cuePhase(nextStep.haptic);
    }
    rafId = requestAnimationFrame(frameLoop);
  }

  btnCue.addEventListener("click", async () => {
    const prevLabel = btnCue.textContent;
    btnCue.disabled = true;
    btnCue.textContent = "Synthesizing...";
    try {
      await cuePhase("alignment");
    } finally {
      btnCue.disabled = false;
      btnCue.textContent = prevLabel;
    }
  });

  btnToggle.addEventListener("click", async () => {
    if (running) {
      running = false;
      cancelAnimationFrame(rafId);
      hrCtrl?.abort();
      try { hrStreamHandle?.stop?.(); } catch {}
      if (!isProxyMode) {
        try { navigator.heartRate?.stop?.(); } catch {}
      }
      btnToggle.textContent = "Begin Session";
      phaseEl.textContent = "Paused";
      statusEl.textContent = `Completed ${cycleCount} cycles`;
      ringEl.style.transform = "scale(1)";
      return;
    }

    running = true;
    baselineBpm = null;
    cycleCount = 0;
    stepIndex = 0;
    stepStartedAt = performance.now();
    btnToggle.textContent = "Stop Session";
    statusEl.textContent = "Active";
    await cuePhase((PATTERNS[cadenceSel.value] || PATTERNS.coherent)[0].haptic);

    if (isProxyMode && hasApiProxy) {
      hrCtrl = new AbortController();
      proxy.watchHeartRate((reading) => onBpmSample(reading?.bpm), { mode: "simulator", signal: hrCtrl.signal })
        .then((handle) => { hrStreamHandle = handle; })
        .catch(() => {});
    } else if (!isProxyMode && typeof navigator.heartRate !== "undefined") {
      hrCtrl = new AbortController();
      navigator.heartRate.start({ mode: "simulator", signal: hrCtrl.signal }).catch(() => {});
    }
    rafId = requestAnimationFrame(frameLoop);
  });
}
