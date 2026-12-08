export function initStudioDeck({ mode = "declarative", proxy = null } = {}) {
  const isProxyMode = mode === "window-api";
  const chip = document.getElementById("proxy-chip");
  const banner = document.getElementById("stock-banner");
  const regBody = document.getElementById("registry-body");

  if (location.origin && location.origin !== "null") {
    document.getElementById("cli-example").textContent =
      `node src/cli.js --mock --auto-grant --target-url=${location.origin}${location.pathname} --allow-origin=${location.origin}`;
  }

  const DECL_MOUNTS = ["accelerator", "thermal", "presence", "localVision", "desktopShell", "fileWorkspace"];

  function mountedDeclCount() {
    return DECL_MOUNTS.filter((k) => typeof navigator[k] !== "undefined").length;
  }

  function refreshStatus() {
    if (isProxyMode) {
      const active = Boolean(proxy?.hasProxy);
      chip.textContent = active ? "window.api Proxy Active" : "window.api Absent (Stock)";
      chip.className = `status-chip ${active ? "live" : "inert"}`;
      banner.hidden = active;
      return;
    }
    const count = mountedDeclCount();
    const anyLazyArmed = DECL_MOUNTS.some((k) => navigator[k]?.__isLazySpecProxy && !navigator[k].__specState?.()?.materialized);
    if (count === 0) {
      chip.textContent = "Capabilities Absent (Stock)";
      chip.className = "status-chip inert";
      banner.hidden = false;
    } else if (anyLazyArmed) {
      chip.textContent = `${count}/6 Lazy Proxies Armed`;
      chip.className = "status-chip live";
      banner.hidden = true;
    } else {
      chip.textContent = `${count}/6 Capabilities Mounted`;
      chip.className = "status-chip live";
      banner.hidden = true;
    }
  }

  function renderTableRows(rowData, emptyText) {
    if (!rowData.length) {
      const td = document.createElement("td");
      td.colSpan = 4;
      td.textContent = emptyText;
      const tr = document.createElement("tr");
      tr.append(td);
      regBody.replaceChildren(tr);
      return;
    }
    const rows = rowData.map((cells) => {
      const tr = document.createElement("tr");
      for (const text of cells) {
        const td = document.createElement("td");
        td.textContent = text;
        tr.append(td);
      }
      return tr;
    });
    regBody.replaceChildren(...rows);
  }

  function refreshRegistry() {
    if (isProxyMode) {
      if (!window.api || typeof window.api.__inspect !== "function") return;
      const { materialized = [] } = window.api.__inspect();
      renderTableRows(
        materialized.map((item) => [
          `window.api.${item.path}`,
          item.plan?.matchedTransports?.join(" + ") || "pure-js",
          String(item.callCount || 0),
          item.plan?.status || "ok",
        ]),
        "No dynamic endpoints materialized yet.",
      );
      return;
    }

    const provs = Array.isArray(navigator.__specProvenance) ? navigator.__specProvenance : [];
    const byMount = new Map();
    for (const p of provs) {
      if (!p?.mount) continue;
      byMount.set(p.mount, p);
    }
    const entries = [...byMount.values()];
    renderTableRows(
      entries.map((p) => [
        p.mount,
        p.transport || "auto",
        p.mode === "lazy-proxy" && !p.materialized ? "0ms armed" : `${p.synthesisMs ?? 0}ms`,
        p.materialized === false ? "lazy-armed" : `${p.verification?.passed ?? 0} pass${p.cached ? " (cached)" : ""}`,
      ]),
      "No declarative provenance entries recorded in stock browser.",
    );
  }

  refreshStatus();
  refreshRegistry();

  window.addEventListener("api-discovered", refreshRegistry);
  window.addEventListener("api-called", refreshRegistry);
  window.addEventListener("spec-materialized", () => {
    refreshStatus();
    refreshRegistry();
  });

  const declActions = {
    accelerator: () => navigator.accelerator.readBudget(),
    thermal: () => navigator.thermal.read(),
    presence: () => navigator.presence.readState(),
    localVision: () => navigator.localVision.analyzeText({ text: document.getElementById("vision-text").value }),
    desktopShell: () => navigator.desktopShell.getShellState(),
    fileWorkspace: () => navigator.fileWorkspace.listWorkspace(),
  };

  for (const btn of document.querySelectorAll("[data-call]")) {
    btn.addEventListener("click", async () => {
      const key = btn.dataset.call;
      const outEl = document.getElementById(`out-${key}`);
      if (isProxyMode) {
        if (!proxy?.hasProxy) {
          outEl.textContent = "Error: window.api is undefined in stock Chrome. Launch via Spec Runtime CDP.";
          return;
        }
        outEl.textContent = "Materializing and executing...";
        try {
          const fn = proxy[key];
          const res = key === "localVision"
            ? await fn(document.getElementById("vision-text").value)
            : await fn();
          outEl.textContent = JSON.stringify(res, null, 2);
        } catch (err) {
          outEl.textContent = `${err?.name || "Error"}: ${err?.message || err}`;
        }
        refreshRegistry();
        return;
      }

      if (typeof navigator[key] === "undefined") {
        outEl.textContent = `Error: navigator.${key} is undefined in stock Chrome. Launch via Spec Runtime CDP.`;
        return;
      }
      outEl.textContent = navigator[key]?.__isLazySpecProxy && !navigator[key].__specState?.()?.materialized
        ? "Materializing lazy spec and executing..."
        : "Executing host transport call...";
      try {
        const res = await declActions[key]();
        outEl.textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        outEl.textContent = `${err?.name || "Error"}: ${err?.message || err}`;
      }
      refreshStatus();
      refreshRegistry();
    });
  }
}
