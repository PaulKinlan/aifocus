const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function fmtSec(ms) {
  return `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)}s`;
}

function lastCodePreview(code) {
  const lines = String(code || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return "";
  const tail = lines[lines.length - 1];
  return tail.length > 52 ? `${tail.slice(0, 49)}...` : tail;
}

export function attachCliReporter(
  activityBus,
  { stream = process.stdout, streamCode = false, isTTY = Boolean(stream?.isTTY) } = {},
) {
  const jobs = new Map();
  let frameIdx = 0;
  let paused = false;
  let spinnerLineVisible = false;
  let timer = null;
  let streamingCodeHeaderJob = null;

  const paint = (ansi, text) => (isTTY ? `${ansi}${text}\x1b[0m` : text);

  function clearSpinner() {
    if (!isTTY || !spinnerLineVisible) return;
    stream.write("\r\x1b[2K");
    spinnerLineVisible = false;
  }

  function writeLine(text) {
    clearSpinner();
    stream.write(`${text}\n`);
    renderSpinner();
  }

  function latestRunningJob() {
    let newest = null;
    for (const j of jobs.values()) {
      if (j.status === "running") newest = j;
    }
    return newest;
  }

  function renderSpinner() {
    if (!isTTY || paused) return;
    const job = latestRunningJob();
    if (!job) return;
    const frame = SPINNER_FRAMES[frameIdx % SPINNER_FRAMES.length];
    const elapsed = fmtSec(Date.now() - job.startedAt);
    const parts = [
      paint("\x1b[36m", frame),
      `${job.mount || job.kind}`,
      paint("\x1b[33m", `[${job.stage}]`),
      elapsed,
    ];
    if (job.reasoningChars > 0) parts.push(`reason:${job.reasoningChars}ch`);
    if (job.codeChars > 0) {
      const lines = job.code.split(/\r?\n/).length;
      parts.push(`code:${job.codeChars}ch/${lines}L`);
    }
    const preview = lastCodePreview(job.code);
    if (preview && job.stage === "streaming") parts.push(paint("\x1b[2m", preview));
    clearSpinner();
    stream.write(`\r${parts.join(" ")}`);
    spinnerLineVisible = true;
  }

  function ensureTimer() {
    if (!isTTY || timer) return;
    timer = setInterval(() => {
      frameIdx += 1;
      if (!paused && latestRunningJob()) renderSpinner();
    }, 120);
    timer.unref?.();
  }

  function stopTimerIfIdle() {
    if (!timer || latestRunningJob()) return;
    clearInterval(timer);
    timer = null;
  }

  const unsubscribe = activityBus.subscribe((evt) => {
    if (!evt) return;

    if (evt.type === "job:start") {
      const job = { ...evt.job, startedAt: Date.now() };
      jobs.set(job.jobId, job);
      ensureTimer();
      const apiNote = job.googleApi ? ` api=${job.googleApi}` : "";
      writeLine(
        `${paint("\x1b[36m", "▶")} ${paint("\x1b[1m", job.mount || job.kind)} (${job.kind}, ${job.transport}) <- ${job.provider}/${job.model}${apiNote}`,
      );
      return;
    }

    if (evt.type === "job:stage") {
      const job = jobs.get(evt.jobId);
      if (job) {
        job.stage = evt.stage;
        job.message = evt.message;
      }
      if (streamingCodeHeaderJob === evt.jobId && evt.stage !== "streaming") {
        if (streamCode) stream.write("\n--- end streamed js ---\n");
        streamingCodeHeaderJob = null;
      }
      writeLine(`  ${paint("\x1b[2m", "├─")} [${evt.stage}] ${evt.message} (${fmtSec(evt.elapsedMs)})`);
      return;
    }

    if (evt.type === "job:attempt") {
      const job = jobs.get(evt.jobId);
      if (job) {
        job.attempt = evt.attempt;
        job.code = "";
        job.codeChars = 0;
      }
      streamingCodeHeaderJob = null;
      writeLine(`  ${paint("\x1b[33m", "├─")} retry attempt ${evt.attempt}/${evt.maxAttempts}`);
      return;
    }

    if (evt.type === "job:plan") {
      const matched = evt.plan?.matchedTransports?.length ? evt.plan.matchedTransports.join("+") : evt.plan?.status;
      writeLine(`  ${paint("\x1b[2m", "├─")} plan: ${matched} — ${evt.plan?.rationale || ""}`);
      return;
    }

    if (evt.type === "job:reasoning-delta") {
      const job = jobs.get(evt.jobId);
      if (job) job.reasoningChars = evt.totalChars;
      return;
    }

    if (evt.type === "job:code-delta") {
      const job = jobs.get(evt.jobId);
      if (job) {
        job.codeChars = evt.totalChars;
        job.code = `${job.code || ""}${evt.delta}`.slice(-4096);
      }
      if (streamCode && evt.delta) {
        clearSpinner();
        if (streamingCodeHeaderJob !== evt.jobId) {
          stream.write("\n--- streaming js ---\n");
          streamingCodeHeaderJob = evt.jobId;
        }
        stream.write(evt.delta);
      }
      return;
    }

    if (evt.type === "job:verify") {
      const v = evt.verification;
      const badge = v?.ok ? paint("\x1b[32m", "PASS") : paint("\x1b[31m", "FAIL");
      writeLine(`  ${paint("\x1b[2m", "├─")} verify attempt ${evt.attempt}: ${badge} (${v?.passed || 0} passed, ${v?.failed || 0} failed)`);
      return;
    }

    if (evt.type === "job:complete") {
      const job = jobs.get(evt.jobId);
      if (job) job.status = evt.status;
      if (streamingCodeHeaderJob === evt.jobId) {
        if (streamCode) stream.write("\n--- end streamed js ---\n");
        streamingCodeHeaderJob = null;
      }
      const badge = evt.status === "error"
        ? paint("\x1b[31m", "ERROR")
        : evt.status === "refused"
          ? paint("\x1b[33m", "REFUSED")
          : evt.cached
            ? paint("\x1b[32m", "CACHE HIT")
            : paint("\x1b[32m", "READY");
      const extra = evt.error ? ` — ${evt.error}` : evt.provenance ? ` (${evt.provenance.provider}/${evt.provenance.model})` : "";
      writeLine(`  ${paint("\x1b[2m", "└─")} ${badge} in ${fmtSec(evt.durationMs)}${extra}`);
      stopTimerIfIdle();
      return;
    }

    if (evt.type === "transport:event") {
      if (evt.kind === "consent-prompt") {
        writeLine(`${paint("\x1b[33m", "[consent needed]")} Origin ${evt.origin} requested '${evt.transport}'`);
      } else if (evt.kind === "consent-granted") {
        writeLine(`${paint("\x1b[32m", "[consent granted]")} ${evt.origin} -> ${evt.transport}`);
      } else if (evt.kind === "consent-denied") {
        writeLine(`${paint("\x1b[31m", "[consent denied]")} ${evt.origin} -> ${evt.transport}`);
      } else if (evt.kind === "rpc-error") {
        writeLine(`${paint("\x1b[31m", "[rpc error]")} ${evt.transport}.${evt.method}: ${evt.error}`);
      }
    }
  });

  return {
    pause() {
      paused = true;
      clearSpinner();
    },
    resume() {
      paused = false;
      renderSpinner();
    },
    stop() {
      paused = true;
      clearSpinner();
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      unsubscribe();
    },
  };
}
