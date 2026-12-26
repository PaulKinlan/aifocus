// /admin/fabric/: dedicated 2-pane Fabric inbox & pull request review app.

import { mountFabricAdmin } from "./admin-fabric.js";

const container = document.querySelector("#mod-fabric");
const statusEl = document.querySelector("#mod-status");
const countEl = document.querySelector('[data-count="fabric"]');

const fabric = mountFabricAdmin({ container, statusEl, countEl });
fabric.load().catch((err) => {
  statusEl.textContent = err.status === 403
    ? "Not authorized. /admin/ and /api/admin/ must be behind Cloudflare Access."
    : `Could not load Fabric inbox: ${err.message}`;
});
