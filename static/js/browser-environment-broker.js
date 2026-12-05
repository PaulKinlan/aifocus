(() => {
  const params = new URLSearchParams(window.location.search);
  if (params.get("embed") === "1") {
    document.documentElement.dataset.embed = "1";
  }

  function postEmbedHeight() {
    if (window.parent === window) return;
    const height = Math.ceil(document.documentElement.scrollHeight);
    window.parent.postMessage({ type: "aifocus:lab-height", height }, window.location.origin);
  }

  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(() => postEmbedHeight());
    ro.observe(document.body);
  }

  const encoder = new TextEncoder();
  const SHA256_RE = /^[0-9a-f]{64}$/;
  const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;
  const TRANSPORT_SCHEMA = "voicebox-transport/1";
  const MAX_TRANSPORT_FILES = 100;
  const MAX_TRANSPORT_BYTES = 4 * 1024 * 1024;

  const BOUNDARY_RANK = {
    unmeasured: 0,
    "not-earned": 1,
    L1: 2,
    "L1.5": 3,
  };

  const PLACEMENT_BOUNDS = {
    browser: { maxDeadlineMs: 300000, maxOutputBytes: 65536, maxActiveTasks: 4 },
    fence: { maxDeadlineMs: 3600000, maxOutputBytes: 65536, maxActiveTasks: 8 },
    "client-native": { maxDeadlineMs: 3600000, maxOutputBytes: 65536, maxActiveTasks: 8 },
    remote: { maxDeadlineMs: 3600000, maxOutputBytes: 65536, maxActiveTasks: 8 },
  };

  const ENVIRONMENTS = [
    {
      id: "browser-tab",
      label: "This Browser Tab (Worker + OPFS)",
      placement: "browser",
      kind: "browser",
      origin: window.location.origin,
      reach: "ambient",
      key: "p256:initializing",
      pinnedKey: "p256:initializing",
      capabilities: ["opfs", "wasm-cell", "sandbox-probe/1"],
      faultBrokenFence: false,
      faultKeySwap: false,
      boundary: {
        schema: "sandbox-probe/1",
        level: "unmeasured",
        filesystem: "not measured",
        processes: "not measured",
        network: "not measured",
        syscalls: "Pending Dedicated Worker probe",
        measuredAt: "not probed yet",
      },
    },
    {
      id: "linux-fence",
      label: "Local Linux Fence (bwrap + systemd)",
      placement: "fence",
      kind: "fence",
      origin: "booted-by-host",
      reach: "ambient",
      key: "p256:3c9f71a2b408e5d1",
      pinnedKey: "p256:3c9f71a2b408e5d1",
      capabilities: ["bwrap-exec", "wasm-cell", "tier3-renderer"],
      faultBrokenFence: false,
      faultKeySwap: false,
      boundary: buildFenceReport(false),
    },
    {
      id: "client-native",
      label: "Client Native Harness (Host ACP / CLI)",
      placement: "client-native",
      kind: "server",
      origin: "http://127.0.0.1:8787",
      reach: "ambient",
      key: "p256:7d12aa440199cf30",
      pinnedKey: "p256:7d12aa440199cf30",
      capabilities: ["acp-delegate", "host-shell", "bluetooth-gatt"],
      faultBrokenFence: false,
      faultKeySwap: false,
      boundary: {
        schema: "sandbox-probe/1",
        level: "not-earned",
        filesystem: "not-fenced (host HOME writable)",
        processes: "not-fenced (shared host PIDs)",
        network: "passes",
        syscalls: "No seccomp filter; unsandboxed OS user",
        measuredAt: new Date().toISOString(),
      },
    },
    {
      id: "remote-server",
      label: "Remote Paired Server (devbox.ts.net)",
      placement: "remote",
      kind: "server",
      origin: "https://devbox.ts.net:8443",
      reach: "paired",
      key: "p256:98be04c11a772e54",
      pinnedKey: "p256:98be04c11a772e54",
      capabilities: ["bwrap-exec", "acp-delegate", "compiler-cache"],
      faultBrokenFence: false,
      faultKeySwap: false,
      boundary: buildFenceReport(false),
    },
  ];

  function buildFenceReport(broken) {
    if (broken) {
      return {
        schema: "sandbox-probe/1",
        level: "not-earned",
        filesystem: "not-fenced (/etc writable violation)",
        processes: "fenced (bwrap --unshare-pid)",
        network: "passes",
        syscalls: "Seccomp: 0; CapEff: 000001ffffffffff (PROBE FAILED)",
        measuredAt: new Date().toISOString(),
      };
    }
    return {
      schema: "sandbox-probe/1",
      level: "L1.5",
      filesystem: "fenced (EROFS /usr /etc, rw sandbox home)",
      processes: "fenced (--unshare-pid, RuntimeMaxSec=1800)",
      network: "passes",
      syscalls: "Seccomp: 2; CapEff: 0",
      measuredAt: new Date().toISOString(),
    };
  }

  let workerInstance = null;
  let activeHandle = null;
  let rpcSeq = 0;

  const registryBody = document.getElementById("registry-body");
  const selectMinBoundary = document.getElementById("select-min-boundary");
  const placementButtons = Array.from(document.querySelectorAll(".placement-toggle"));
  const btnRequestEnv = document.getElementById("btn-request-env");
  const pickerDialog = document.getElementById("picker-dialog");
  const pickerSummary = document.getElementById("picker-summary");
  const pickerList = document.getElementById("picker-list");
  const btnClosePicker = document.getElementById("btn-close-picker");

  const handleStatusBadge = document.getElementById("handle-status-badge");
  const metaLabel = document.getElementById("meta-label");
  const metaKey = document.getElementById("meta-key");
  const metaBoundary = document.getElementById("meta-boundary");
  const metaBounds = document.getElementById("meta-bounds");

  const btnProbeHandle = document.getElementById("btn-probe-handle");
  const btnExecValid = document.getElementById("btn-exec-valid");
  const btnExecOverTime = document.getElementById("btn-exec-over-time");
  const btnExecOverBytes = document.getElementById("btn-exec-over-bytes");
  const btnRevokeHandle = document.getElementById("btn-revoke-handle");
  const btnReplayRevoked = document.getElementById("btn-replay-revoked");
  const execOutput = document.getElementById("exec-output");

  const transportBadge = document.getElementById("transport-badge");
  const transportOutput = document.getElementById("transport-output");
  const btnXferClean = document.getElementById("btn-xfer-clean");
  const btnXferDotfile = document.getElementById("btn-xfer-dotfile");
  const btnXferTraversal = document.getElementById("btn-xfer-traversal");
  const btnXferTamper = document.getElementById("btn-xfer-tamper");
  const btnXferBudget = document.getElementById("btn-xfer-budget");

  const auditList = document.getElementById("audit-list");
  const btnClearLog = document.getElementById("btn-clear-log");

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function boundaryBadgeClass(level) {
    if (level === "L1.5" || level === "L1") return "ok";
    if (level === "unmeasured") return "warn";
    return "bad";
  }

  function boundaryLabelText(level) {
    if (level === "L1.5") return "✓ L1.5 Earned";
    if (level === "L1") return "✓ L1 Earned";
    if (level === "unmeasured") return "◐ Unmeasured";
    return "✕ Not Earned";
  }

  function addAudit(action, ok, code, detail) {
    const item = createEl("li", "audit-item");
    const head = createEl("div", "row between");
    const left = createEl("span", "mono", `${new Date().toISOString().slice(11, 19)} · ${action}`);
    const badge = createEl(
      "span",
      `badge ${ok ? "ok" : "bad"}`,
      `${ok ? "✓ Allowed" : "✕ Refused"}${code ? ` (${code})` : ""}`
    );
    head.append(left, badge);
    const body = createEl("div", "muted", detail);
    item.append(head, body);
    auditList.prepend(item);
    while (auditList.children.length > 30) {
      auditList.lastElementChild.remove();
    }
    postEmbedHeight();
  }

  async function sha256Hex(text) {
    const bytes = encoder.encode(text);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function validateTransportPath(relPath) {
    if (typeof relPath !== "string" || relPath.trim().length === 0) {
      return { ok: false, refused: "invalid-transport-path", why: "transport path must be a non-empty string" };
    }
    if (relPath.includes("\0")) {
      return { ok: false, refused: "invalid-transport-path", why: "transport path contains null byte" };
    }
    if (relPath.includes("\\")) {
      return { ok: false, refused: "invalid-transport-path", why: `transport path '${relPath}' uses backslash` };
    }
    if (relPath.startsWith("/") || WINDOWS_DRIVE_RE.test(relPath)) {
      return { ok: false, refused: "outside-root", why: `transport path '${relPath}' is absolute outside root` };
    }
    const segments = relPath.split("/");
    for (const seg of segments) {
      if (seg === "..") {
        return { ok: false, refused: "outside-root", why: `transport path '${relPath}' escapes root via '..'` };
      }
      if (seg === "" || seg === ".") {
        return { ok: false, refused: "invalid-transport-path", why: `transport path '${relPath}' contains empty or '.' segment` };
      }
      if (seg === ".git") {
        return { ok: false, refused: "dotfile-refused", why: `transport path '${relPath}' targets .git directory` };
      }
      if (seg.startsWith(".")) {
        return { ok: false, refused: "dotfile-refused", why: `dotfile segment '${seg}' refused on export and import` };
      }
    }
    return { ok: true, normalized: segments.join("/") };
  }

  async function validateTransportBundle(bundle) {
    if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
      return { ok: false, refused: "invalid-bundle", why: "bundle must be an object" };
    }
    if (bundle.schema !== TRANSPORT_SCHEMA) {
      return { ok: false, refused: "unsupported-schema", why: `unsupported schema '${String(bundle.schema)}'` };
    }
    if (!Array.isArray(bundle.files)) {
      return { ok: false, refused: "invalid-files", why: "bundle.files must be an array" };
    }
    if (bundle.files.length > MAX_TRANSPORT_FILES) {
      return {
        ok: false,
        refused: "too-many-files",
        why: `bundle lists ${bundle.files.length} files, exceeding limit of ${MAX_TRANSPORT_FILES}`,
      };
    }

    const seen = new Set();
    let totalBytes = 0;

    for (const entry of bundle.files) {
      if (!entry || typeof entry !== "object") {
        return { ok: false, refused: "invalid-file-entry", why: "entry must be an object" };
      }
      const check = validateTransportPath(entry.path);
      if (!check.ok) return check;
      if (seen.has(check.normalized)) {
        return { ok: false, refused: "duplicate-path", why: `duplicate path '${check.normalized}'` };
      }
      seen.add(check.normalized);

      if (typeof entry.content !== "string") {
        return { ok: false, refused: "invalid-file-content", why: "content must be UTF-8 text" };
      }
      if (typeof entry.sha256 !== "string" || !SHA256_RE.test(entry.sha256)) {
        return { ok: false, refused: "invalid-sha256", why: `invalid sha256 on '${check.normalized}'` };
      }

      const actualBytes = encoder.encode(entry.content).byteLength;
      if (actualBytes !== entry.bytes) {
        return {
          ok: false,
          refused: "bytes-mismatch",
          why: `'${check.normalized}' byte count ${actualBytes} does not match declared ${entry.bytes}`,
        };
      }
      const digest = await sha256Hex(entry.content);
      if (digest !== entry.sha256) {
        return {
          ok: false,
          refused: "sha256-mismatch",
          why: `'${check.normalized}' SHA-256 mismatch: expected ${entry.sha256.slice(0, 12)}, measured ${digest.slice(0, 12)}`,
        };
      }
      totalBytes += actualBytes;
      if (totalBytes > MAX_TRANSPORT_BYTES) {
        return {
          ok: false,
          refused: "bundle-too-large",
          why: `bundle bytes (${totalBytes}) exceed cap (${MAX_TRANSPORT_BYTES})`,
        };
      }
    }

    return { ok: true, count: bundle.files.length, totalBytes };
  }

  function ensureWorker() {
    if (!workerInstance) {
      workerInstance = new Worker("/js/browser-env-worker.js");
    }
    return workerInstance;
  }

  function bindWorkerPort(env) {
    return new Promise((resolve, reject) => {
      const worker = ensureWorker();
      const channel = new MessageChannel();

      function onMessage(event) {
        if (event.data && event.data.type === "bound") {
          channel.port1.removeEventListener("message", onMessage);
          resolve(channel.port1);
        }
      }
      function onError(err) {
        worker.removeEventListener("error", onError);
        reject(new Error(err.message || "Worker boot error"));
      }

      channel.port1.addEventListener("message", onMessage);
      channel.port1.start();
      worker.addEventListener("error", onError, { once: true });
      worker.postMessage(
        {
          type: "bind-port",
          key: env.key,
          origin: window.location.origin,
          capabilities: env.capabilities,
        },
        [channel.port2]
      );
    });
  }

  function bindSimulatedPort(env) {
    const channel = new MessageChannel();
    const bounds = PLACEMENT_BOUNDS[env.placement];
    let revoked = false;

    channel.port2.onmessage = async (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      const { id, action } = msg;

      if (action === "revoke") {
        revoked = true;
        channel.port2.postMessage({ id, ok: true, revoked: true });
        return;
      }

      if (revoked) {
        channel.port2.postMessage({
          id,
          ok: false,
          refused: "NotAllowedError",
          why: "environment grant was revoked; call navigator.environments.request() again",
        });
        return;
      }

      if (env.faultKeySwap || env.key !== env.pinnedKey) {
        channel.port2.postMessage({
          id,
          ok: false,
          refused: "environment-key-mismatch",
          why: `pinned key ${env.pinnedKey} does not match host handshake key ${env.key}`,
        });
        return;
      }

      if (action === "probe") {
        const refreshed = env.placement === "fence" || env.placement === "remote"
          ? buildFenceReport(env.faultBrokenFence)
          : { ...env.boundary, measuredAt: new Date().toISOString() };
        env.boundary = refreshed;
        channel.port2.postMessage({ id, ok: true, report: refreshed });
        return;
      }

      if (action === "exec") {
        const deadlineMs = Number(msg.deadlineMs ?? 5000);
        const maxOutputBytes = Number(msg.maxOutputBytes ?? 16384);
        if (deadlineMs > bounds.maxDeadlineMs) {
          channel.port2.postMessage({
            id,
            ok: false,
            refused: "unbounded-executor",
            why: `deadlineMs ${deadlineMs} exceeds ${env.placement} max ${bounds.maxDeadlineMs} ms`,
          });
          return;
        }
        if (maxOutputBytes > bounds.maxOutputBytes) {
          channel.port2.postMessage({
            id,
            ok: false,
            refused: "unbounded-executor",
            why: `maxOutputBytes ${maxOutputBytes} exceeds ${env.placement} max ${bounds.maxOutputBytes} B`,
          });
          return;
        }
        const summary = JSON.stringify({
          placement: env.placement,
          key: env.key,
          boundaryLevel: env.boundary.level,
          sandboxStatus: env.boundary.syscalls,
        });
        channel.port2.postMessage({
          id,
          ok: true,
          elapsedMs: 1.4,
          outputBytes: encoder.encode(summary).byteLength,
          result: summary,
        });
        return;
      }

      if (action === "import-bundle") {
        const check = await validateTransportBundle(msg.bundle);
        channel.port2.postMessage({ id, ...check });
        return;
      }

      channel.port2.postMessage({ id, ok: false, refused: "unknown-action", why: "unsupported action" });
    };
    channel.port2.start();
    channel.port1.start();
    return Promise.resolve(channel.port1);
  }

  function rpcOverPort(port, payload) {
    return new Promise((resolve) => {
      const id = ++rpcSeq;
      function onMessage(event) {
        if (!event.data || event.data.id !== id) return;
        port.removeEventListener("message", onMessage);
        resolve(event.data);
      }
      port.addEventListener("message", onMessage);
      port.postMessage({ ...payload, id });
    });
  }

  async function initBrowserIdentity() {
    try {
      const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
      const spki = await crypto.subtle.exportKey("spki", kp.publicKey);
      const digest = await crypto.subtle.digest("SHA-256", spki);
      const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
      const browserEnv = ENVIRONMENTS[0];
      browserEnv.key = `p256:${hex.slice(0, 16)}`;
      browserEnv.pinnedKey = browserEnv.key;

      const port = await bindWorkerPort(browserEnv);
      const probeRes = await rpcOverPort(port, { action: "probe" });
      if (probeRes.ok && probeRes.report) {
        browserEnv.boundary = probeRes.report;
      }
      await rpcOverPort(port, { action: "revoke" });
      port.close();
      renderRegistry();
      addAudit("boot.worker-probe", true, browserEnv.boundary.level, `Probed Dedicated Worker in background (${browserEnv.key}).`);
    } catch (err) {
      addAudit("boot.worker-probe", false, "worker-error", String(err));
    }
  }

  function renderRegistry() {
    const frag = document.createDocumentFragment();
    for (const env of ENVIRONMENTS) {
      const tr = document.createElement("tr");
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = env.label;
      tr.appendChild(th);

      const tdPlace = createEl("td", "mono", `${env.placement} (${env.reach})`);
      const tdKey = createEl("td", "mono", env.key);

      const tdBound = document.createElement("td");
      tdBound.appendChild(
        createEl("span", `badge ${boundaryBadgeClass(env.boundary.level)}`, boundaryLabelText(env.boundary.level))
      );

      const b = PLACEMENT_BOUNDS[env.placement];
      const tdBounds = createEl("td", "mono", `${Math.round(b.maxDeadlineMs / 1000)}s / ${Math.round(b.maxOutputBytes / 1024)} KiB`);

      const tdProbe = document.createElement("td");
      if (env.id === "linux-fence") {
        const btn = createEl("button", "", env.faultBrokenFence ? "Restore L1.5 Probe" : "Break Fence Probe");
        btn.type = "button";
        btn.addEventListener("click", () => {
          env.faultBrokenFence = !env.faultBrokenFence;
          env.boundary = buildFenceReport(env.faultBrokenFence);
          renderRegistry();
          syncHandleUI();
          addAudit(
            "probe.mutate-fence",
            !env.faultBrokenFence,
            env.boundary.level,
            env.faultBrokenFence ? "Simulated seccomp off + writable /etc on Linux fence." : "Restored L1.5 Seccomp=2 + EROFS mounts."
          );
        });
        tdProbe.appendChild(btn);
      } else if (env.id === "remote-server") {
        const btn = createEl("button", "", env.faultKeySwap ? "Restore Pinned Key" : "Simulate Key Swap");
        btn.type = "button";
        btn.addEventListener("click", () => {
          env.faultKeySwap = !env.faultKeySwap;
          env.key = env.faultKeySwap ? "p256:deadbeef0000cafe" : env.pinnedKey;
          renderRegistry();
          syncHandleUI();
          addAudit(
            "identity.key-swap",
            !env.faultKeySwap,
            env.faultKeySwap ? "environment-key-mismatch" : "key-restored",
            env.faultKeySwap
              ? `Swapped handshake key at ${env.origin} while keeping label unchanged.`
              : `Restored pinned identity key ${env.pinnedKey}.`
          );
        });
        tdProbe.appendChild(btn);
      } else if (env.id === "browser-tab") {
        tdProbe.appendChild(createEl("span", "muted", "Live Worker probe"));
      } else {
        tdProbe.appendChild(createEl("span", "muted", "Ambient OS user (always L0)"));
      }

      tr.append(tdPlace, tdKey, tdBound, tdBounds, tdProbe);
      frag.appendChild(tr);
    }
    registryBody.replaceChildren(frag);
    postEmbedHeight();
  }

  function selectedPlacements() {
    return placementButtons
      .filter((b) => b.getAttribute("aria-pressed") === "true")
      .map((b) => b.dataset.placement);
  }

  function openPicker() {
    const minLevel = selectMinBoundary.value;
    const minRank = BOUNDARY_RANK[minLevel] ?? 2;
    const allowedPlacements = new Set(selectedPlacements());

    pickerSummary.textContent = `Caller asked for placements=[${[...allowedPlacements].join(", ") || "none"}], minBoundary="${minLevel}". Environments below threshold or missing pinned keys cannot be granted.`;

    const frag = document.createDocumentFragment();
    for (const env of ENVIRONMENTS) {
      const opt = createEl("div", "picker-option");
      const top = createEl("div", "row between");
      const title = createEl("strong", "", `${env.label} [${env.placement}]`);
      const badge = createEl(
        "span",
        `badge ${boundaryBadgeClass(env.boundary.level)}`,
        boundaryLabelText(env.boundary.level)
      );
      top.append(title, badge);

      const meta = createEl(
        "div",
        "mono muted",
        `key=${env.key} | origin=${env.origin} | fs=${env.boundary.filesystem} | syscalls=${env.boundary.syscalls}`
      );

      let blockReason = "";
      if (!allowedPlacements.has(env.placement)) {
        blockReason = `Placement '${env.placement}' was not requested by the caller.`;
      } else if (env.faultKeySwap || env.key !== env.pinnedKey) {
        blockReason = `Refused (environment-key-mismatch): origin key changed since pairing.`;
      } else if ((BOUNDARY_RANK[env.boundary.level] ?? 0) < minRank) {
        blockReason = `Blocked: observed boundary '${env.boundary.level}' is below minBoundary '${minLevel}'.`;
      }

      const actionRow = createEl("div", "row between");
      const statusNote = createEl(
        "span",
        "muted",
        blockReason || `Capabilities: ${env.capabilities.join(", ")}`
      );
      const grantBtn = createEl("button", blockReason ? "" : "primary", blockReason ? "Blocked" : "Grant Scoped Port");
      grantBtn.type = "button";
      grantBtn.disabled = Boolean(blockReason);
      grantBtn.addEventListener("click", async () => {
        await grantEnvironment(env);
        pickerDialog.close();
      });
      actionRow.append(statusNote, grantBtn);

      opt.append(top, meta, actionRow);
      frag.appendChild(opt);
    }
    pickerList.replaceChildren(frag);
    pickerDialog.showModal();
  }

  async function grantEnvironment(env) {
    if (activeHandle && !activeHandle.revoked) {
      await rpcOverPort(activeHandle.port, { action: "revoke" });
      activeHandle.port.close();
    }
    const port = env.placement === "browser" ? await bindWorkerPort(env) : await bindSimulatedPort(env);
    activeHandle = {
      env,
      port,
      pinnedKey: env.key,
      bounds: PLACEMENT_BOUNDS[env.placement],
      revoked: false,
    };
    if (env.placement === "browser") {
      const probeRes = await rpcOverPort(port, { action: "probe" });
      if (probeRes.ok && probeRes.report) env.boundary = probeRes.report;
    }
    renderRegistry();
    syncHandleUI();
    execOutput.textContent = `Granted scoped MessagePort to "${env.label}" (${env.placement}).\nKey pinned: ${env.key}\nObserved boundary: ${env.boundary.level}`;
    addAudit(
      "environments.request",
      true,
      env.boundary.level,
      `Granted MessagePort to ${env.label} (${env.key}).`
    );
  }

  function syncHandleUI() {
    if (!activeHandle) {
      handleStatusBadge.className = "badge warn";
      handleStatusBadge.textContent = "○ None Granted";
      metaLabel.textContent = "Request via picker above";
      metaKey.textContent = "-";
      metaBoundary.textContent = "-";
      metaBounds.textContent = "-";
      for (const btn of [btnProbeHandle, btnExecValid, btnExecOverTime, btnExecOverBytes, btnRevokeHandle, btnReplayRevoked]) {
        btn.disabled = true;
      }
      return;
    }

    const { env, revoked, bounds } = activeHandle;
    const keyBroken = env.key !== activeHandle.pinnedKey;

    if (revoked) {
      handleStatusBadge.className = "badge bad";
      handleStatusBadge.textContent = "✕ Revoked";
    } else if (keyBroken) {
      handleStatusBadge.className = "badge bad";
      handleStatusBadge.textContent = "✕ Key Mismatch";
    } else {
      handleStatusBadge.className = `badge ${boundaryBadgeClass(env.boundary.level)}`;
      handleStatusBadge.textContent = `✓ Active (${env.boundary.level})`;
    }

    metaLabel.textContent = env.label;
    metaKey.textContent = `${env.placement} · ${activeHandle.pinnedKey}`;
    metaBoundary.textContent = `${env.boundary.level} · ${env.boundary.measuredAt}`;
    metaBounds.textContent = `max ${Math.round(bounds.maxDeadlineMs / 1000)}s · ${Math.round(bounds.maxOutputBytes / 1024)} KiB · ${bounds.maxActiveTasks} tasks`;

    btnProbeHandle.disabled = revoked;
    btnExecValid.disabled = revoked;
    btnExecOverTime.disabled = revoked;
    btnExecOverBytes.disabled = revoked;
    btnRevokeHandle.disabled = revoked;
    btnReplayRevoked.disabled = !revoked;
    postEmbedHeight();
  }

  async function runExec(deadlineMs, maxOutputBytes, label) {
    if (!activeHandle) return;
    if (activeHandle.revoked) {
      const res = await rpcOverPort(activeHandle.port, { action: "exec", deadlineMs, maxOutputBytes });
      execOutput.textContent = JSON.stringify(res, null, 2);
      addAudit(label, false, res.refused, res.why);
      return;
    }
    if (activeHandle.env.key !== activeHandle.pinnedKey) {
      const err = {
        ok: false,
        refused: "environment-key-mismatch",
        why: `Grant pinned key ${activeHandle.pinnedKey} does not match current host key ${activeHandle.env.key}`,
      };
      execOutput.textContent = JSON.stringify(err, null, 2);
      addAudit(label, false, err.refused, err.why);
      return;
    }
    const res = await rpcOverPort(activeHandle.port, {
      action: "exec",
      deadlineMs,
      maxOutputBytes,
      nonce: Date.now(),
    });
    execOutput.textContent = JSON.stringify(res, null, 2);
    addAudit(
      label,
      Boolean(res.ok),
      res.ok ? `${res.outputBytes} B in ${res.elapsedMs}ms` : res.refused,
      res.ok ? `Executed via MessagePort in ${activeHandle.env.placement} placement.` : res.why
    );
  }

  async function buildSampleCleanBundle() {
    const f1 = `// Trial stress check\nexport const verified = true;\n`;
    const f2 = `# Trial Contract\n- placement: opfs\n- status: experimental\n`;
    return {
      schema: TRANSPORT_SCHEMA,
      sourceEnvironment: ENVIRONMENTS[0].key,
      sourceKind: "opfs",
      exportedAt: new Date().toISOString(),
      files: [
        { path: "src/check.js", bytes: encoder.encode(f1).byteLength, sha256: await sha256Hex(f1), content: f1 },
        { path: "agents.md", bytes: encoder.encode(f2).byteLength, sha256: await sha256Hex(f2), content: f2 },
      ],
    };
  }

  async function runTransportTest(mode) {
    let result;
    if (mode === "clean") {
      if (activeHandle && !activeHandle.revoked && activeHandle.env.placement === "browser") {
        const exp = await rpcOverPort(activeHandle.port, { action: "export-bundle" });
        if (exp.ok) {
          const check = await validateTransportBundle(exp.bundle);
          result = { stage: "worker-export-and-verify", ...check, bundleFiles: exp.bundle.files.map((f) => f.path) };
        } else {
          result = exp;
        }
      } else {
        const bundle = await buildSampleCleanBundle();
        const port = activeHandle && !activeHandle.revoked ? activeHandle.port : await bindWorkerPort(ENVIRONMENTS[0]);
        const imp = await rpcOverPort(port, { action: "import-bundle", bundle });
        if (!activeHandle || activeHandle.revoked) {
          await rpcOverPort(port, { action: "revoke" });
          port.close();
        }
        result = imp;
      }
    } else if (mode === "dotfile") {
      const content = "export SECRET_TOKEN=compromised\n";
      result = await validateTransportBundle({
        schema: TRANSPORT_SCHEMA,
        sourceEnvironment: "probe-sender",
        sourceKind: "opfs",
        exportedAt: new Date().toISOString(),
        files: [{ path: ".bashrc", bytes: encoder.encode(content).byteLength, sha256: await sha256Hex(content), content }],
      });
    } else if (mode === "traversal") {
      const content = "root:x:0:0\n";
      result = await validateTransportBundle({
        schema: TRANSPORT_SCHEMA,
        sourceEnvironment: "probe-sender",
        sourceKind: "opfs",
        exportedAt: new Date().toISOString(),
        files: [{ path: "../../etc/passwd", bytes: encoder.encode(content).byteLength, sha256: await sha256Hex(content), content }],
      });
    } else if (mode === "tamper") {
      const bundle = await buildSampleCleanBundle();
      bundle.files[0].content = bundle.files[0].content.replace("true", "false");
      result = await validateTransportBundle(bundle);
    } else if (mode === "budget") {
      const files = [];
      for (let i = 0; i < 105; i++) {
        files.push({ path: `src/f${i}.txt`, bytes: 2, sha256: "0".repeat(64), content: "ok" });
      }
      result = await validateTransportBundle({
        schema: TRANSPORT_SCHEMA,
        sourceEnvironment: "probe-sender",
        sourceKind: "opfs",
        exportedAt: new Date().toISOString(),
        files,
      });
    }

    transportBadge.className = `badge ${result.ok ? "ok" : "bad"}`;
    transportBadge.textContent = result.ok ? "✓ Verified" : `✕ ${result.refused}`;
    transportOutput.textContent = JSON.stringify(result, null, 2);
    addAudit(
      `transport.${mode}`,
      Boolean(result.ok),
      result.ok ? "verified" : result.refused,
      result.ok
        ? `Transferred ${result.count ?? result.importedCount} SHA-256 verified files under voicebox-transport/1.`
        : result.why
    );
    postEmbedHeight();
  }

  for (const btn of placementButtons) {
    btn.addEventListener("click", () => {
      const pressed = btn.getAttribute("aria-pressed") === "true";
      btn.setAttribute("aria-pressed", String(!pressed));
    });
  }

  btnRequestEnv.addEventListener("click", openPicker);
  btnClosePicker.addEventListener("click", () => pickerDialog.close());

  btnProbeHandle.addEventListener("click", async () => {
    if (!activeHandle || activeHandle.revoked) return;
    const res = await rpcOverPort(activeHandle.port, { action: "probe" });
    if (res.ok && res.report) activeHandle.env.boundary = res.report;
    renderRegistry();
    syncHandleUI();
    execOutput.textContent = JSON.stringify(res, null, 2);
    addAudit("handle.probe", Boolean(res.ok), res.ok ? res.report.level : res.refused, res.ok ? res.report.syscalls : res.why);
  });

  btnExecValid.addEventListener("click", () => runExec(5000, 16384, "handle.exec"));
  btnExecOverTime.addEventListener("click", () => {
    const overMs = activeHandle ? activeHandle.bounds.maxDeadlineMs + 100000 : 400000;
    return runExec(overMs, 16384, "handle.attack-deadline");
  });
  btnExecOverBytes.addEventListener("click", () => runExec(5000, 131072, "handle.attack-output"));

  btnRevokeHandle.addEventListener("click", async () => {
    if (!activeHandle || activeHandle.revoked) return;
    activeHandle.revoked = true;
    await rpcOverPort(activeHandle.port, { action: "revoke" });
    syncHandleUI();
    execOutput.textContent = "EnvironmentHandle revoked. Next call on its MessagePort must fail with NotAllowedError.";
    addAudit("handle.revoke", true, "revoked", `Revoked ${activeHandle.env.label}; MessagePort closed for new mutations.`);
  });

  btnReplayRevoked.addEventListener("click", () => runExec(5000, 16384, "handle.replay-revoked"));

  btnXferClean.addEventListener("click", () => runTransportTest("clean"));
  btnXferDotfile.addEventListener("click", () => runTransportTest("dotfile"));
  btnXferTraversal.addEventListener("click", () => runTransportTest("traversal"));
  btnXferTamper.addEventListener("click", () => runTransportTest("tamper"));
  btnXferBudget.addEventListener("click", () => runTransportTest("budget"));

  btnClearLog.addEventListener("click", () => {
    auditList.replaceChildren();
    postEmbedHeight();
  });

  renderRegistry();
  syncHandleUI();
  void initBrowserIdentity();
})();
