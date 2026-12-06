import { mountApiPlayground } from "./api-playground.js";
import { mountWorkbench } from "./workbench.js";

export { mountWorkbench, mountApiPlayground };

const SKIP_PLAYGROUND_PAGES = new Set([
  "/",
  "/index.html",
  "/about.html",
  "/build.html",
  "/docs.html",
  "/transports.html",
  "/window-api.html",
  "/idl-studio.html",
  "/hf-api-studio.html",
  "/spec-labs.html",
  "/loading.html",
  "/compare-formats.html",
]);

export function mountActivityHud({ expandedByDefault = false, container = null, onConnected = null } = {}) {
  const wb = mountWorkbench({
    loadingHudContainer: container || undefined,
    onStreamConnected: onConnected || undefined,
  });
  if (!wb) return null;
  if (expandedByDefault && !container) {
    wb.openInspector("stream");
  }
  const hud = container
    ? document.querySelector(`${container} [data-spec-activity-hud]`)
    : document.querySelector("[data-spec-activity-hud]");
  return { hud };
}

export async function mountModelSwitcher() {
  return mountWorkbench();
}

export function mountSourceInspector(containerSelector = "#experiment-source-drawer") {
  return mountWorkbench({ sourceContainerSelector: containerSelector });
}

export function mountProvenancePanel(containerSelector = "#provenance-panel") {
  const wb = mountWorkbench({ provenanceSelector: containerSelector });
  const pagePath = document.body?.dataset?.page || location.pathname;
  if (!SKIP_PLAYGROUND_PAGES.has(pagePath)) {
    const provHost = document.querySelector(containerSelector);
    let pgMount = document.getElementById("api-playground-mount");
    if (!pgMount && provHost && provHost.parentNode) {
      pgMount = document.createElement("section");
      pgMount.id = "api-playground-mount";
      provHost.parentNode.insertBefore(pgMount, provHost);
    }
    if (pgMount) {
      mountApiPlayground({ container: pgMount, pagePath });
    }
  }
  wb?.renderProvenanceStrip(containerSelector);
  return wb;
}
