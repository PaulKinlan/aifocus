export function createActivityBus({ maxJobs = 20, maxTransportEvents = 40 } = {}) {
  let seq = 0;
  const listeners = new Set();
  const jobs = new Map();
  const transportEvents = [];
  const pendingConsent = new Map();

  function emit(event) {
    for (const fn of [...listeners]) {
      try {
        fn(event);
      } catch {}
    }
  }

  function snapshotJob(job) {
    return {
      ...job,
      stages: [...job.stages],
      elapsedMs: job.status === "running" ? Date.now() - job.startedAt : job.durationMs,
    };
  }

  function recordTransportEvent(evt = {}) {
    const key = evt.origin && evt.transport ? `${evt.origin}::${evt.transport}` : null;
    if (evt.kind === "consent-prompt" && key) {
      pendingConsent.set(key, {
        origin: evt.origin,
        transport: evt.transport,
        startedAt: Date.now(),
      });
    } else if (
      (evt.kind === "consent-granted" || evt.kind === "consent-denied" || evt.kind === "consent-cancelled") &&
      key
    ) {
      pendingConsent.delete(key);
    }

    const entry = { ts: Date.now(), ...evt };
    transportEvents.push(entry);
    while (transportEvents.length > maxTransportEvents) transportEvents.shift();

    emit({
      type: "transport:event",
      ...entry,
      pendingConsents: [...pendingConsent.values()],
    });
  }

  function createJob(meta = {}) {
    const jobId = `job-${++seq}`;
    const now = Date.now();
    const job = {
      jobId,
      kind: meta.kind || "eager-spec",
      mount: meta.mount || "",
      transport: meta.transport || "auto",
      format: meta.format || "webidl",
      provider: meta.provider || "mock",
      model: meta.model || "deterministic-mock-v1",
      googleApi: meta.googleApi || null,
      url: meta.url || "",
      status: "running",
      stage: "parse",
      message: meta.message || `Starting ${meta.mount || meta.kind}...`,
      startedAt: now,
      updatedAt: now,
      durationMs: 0,
      cached: false,
      attempt: 1,
      maxAttempts: 3,
      plan: null,
      reasoningChars: 0,
      reasoningTail: "",
      codeChars: 0,
      code: "",
      verification: null,
      provenance: null,
      stages: [{ ts: now, elapsedMs: 0, stage: "parse", message: meta.message || "Initialized", detail: null }],
      error: null,
    };

    jobs.set(jobId, job);
    while (jobs.size > maxJobs) {
      const oldestKey = jobs.keys().next().value;
      if (oldestKey) jobs.delete(oldestKey);
    }

    emit({ type: "job:start", job: snapshotJob(job) });

    return {
      jobId,
      stage(stageName, message, detail = null) {
        const ts = Date.now();
        const elapsedMs = ts - job.startedAt;
        job.stage = stageName;
        job.message = message;
        job.updatedAt = ts;
        job.stages.push({ ts, elapsedMs, stage: stageName, message, detail });
        emit({ type: "job:stage", jobId, stage: stageName, message, detail, elapsedMs });
      },
      plan(planObj) {
        job.plan = planObj;
        job.updatedAt = Date.now();
        emit({ type: "job:plan", jobId, plan: planObj, elapsedMs: job.updatedAt - job.startedAt });
      },
      reasoningDelta(delta, attempt = job.attempt) {
        const chunk = String(delta || "");
        if (!chunk) return;
        job.reasoningChars += chunk.length;
        job.reasoningTail = (job.reasoningTail + chunk).slice(-1500);
        job.updatedAt = Date.now();
        emit({
          type: "job:reasoning-delta",
          jobId,
          delta: chunk,
          totalChars: job.reasoningChars,
          tail: job.reasoningTail,
          attempt,
          elapsedMs: job.updatedAt - job.startedAt,
        });
      },
      codeDelta(delta, attempt = job.attempt) {
        const chunk = String(delta || "");
        if (!chunk) return;
        job.codeChars += chunk.length;
        if (job.code.length < 65536) {
          job.code = (job.code + chunk).slice(0, 65536);
        }
        job.updatedAt = Date.now();
        emit({
          type: "job:code-delta",
          jobId,
          delta: chunk,
          totalChars: job.codeChars,
          attempt,
          elapsedMs: job.updatedAt - job.startedAt,
        });
      },
      resetAttempt(attempt, maxAttempts = 3) {
        job.attempt = attempt;
        job.maxAttempts = maxAttempts;
        job.code = "";
        job.codeChars = 0;
        job.updatedAt = Date.now();
        emit({
          type: "job:attempt",
          jobId,
          attempt,
          maxAttempts,
          elapsedMs: job.updatedAt - job.startedAt,
        });
      },
      verify(verification, attempt = job.attempt) {
        job.verification = verification;
        job.updatedAt = Date.now();
        emit({
          type: "job:verify",
          jobId,
          attempt,
          verification,
          elapsedMs: job.updatedAt - job.startedAt,
        });
      },
      complete(data = {}) {
        const ts = Date.now();
        const status = data.status || "complete";
        job.status = status;
        job.stage = status;
        job.cached = Boolean(data.cached);
        job.durationMs = ts - job.startedAt;
        job.updatedAt = ts;
        if (typeof data.code === "string") {
          job.code = data.code.slice(0, 65536);
          job.codeChars = data.code.length;
        }
        if (data.provenance !== undefined) job.provenance = data.provenance;
        if (data.error) job.error = data.error;
        if (data.message) job.message = data.message;
        emit({
          type: "job:complete",
          jobId,
          status: job.status,
          cached: job.cached,
          durationMs: job.durationMs,
          provenance: job.provenance,
          error: job.error,
          code: job.code,
          verification: job.verification,
        });
      },
      fail(err) {
        const ts = Date.now();
        job.status = "error";
        job.stage = "error";
        job.durationMs = ts - job.startedAt;
        job.updatedAt = ts;
        job.error = String(err?.message || err);
        job.message = job.error;
        emit({
          type: "job:complete",
          jobId,
          status: "error",
          cached: false,
          durationMs: job.durationMs,
          provenance: null,
          error: job.error,
        });
      },
    };
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function getSnapshot() {
    const all = [...jobs.values()].map(snapshotJob);
    return {
      activeJobs: all.filter((j) => j.status === "running"),
      recentJobs: all.slice(-12).reverse(),
      transportEvents: [...transportEvents],
      pendingConsents: [...pendingConsent.values()],
    };
  }

  return {
    subscribe,
    emit,
    createJob,
    recordTransportEvent,
    getSnapshot,
  };
}
