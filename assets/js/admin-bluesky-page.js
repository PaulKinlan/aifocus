// /admin/bluesky/: dedicated Bluesky publishing and responses app.

import { mountBlueskyAdmin } from "./admin-bluesky.js";

const container = document.querySelector("#mod-bluesky");
const statusEl = document.querySelector("#mod-status");
const countEl = document.querySelector('[data-count="bluesky"]');

const bluesky = mountBlueskyAdmin({ container, statusEl, countEl });
bluesky.load().catch((err) => {
  statusEl.textContent = err.status === 403
    ? "Not authorized. /admin/ and /api/admin/ must be behind Cloudflare Access."
    : `Could not load Bluesky studio: ${err.message}`;
});
