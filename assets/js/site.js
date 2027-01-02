// assets/js/site.js - promotes the preloaded font stylesheet without an inline
// event handler attribute.
//
// The site CSP's script-src no longer allows 'unsafe-inline' (aifocus-5wrp): it
// pins each inline <script> by sha256 hash, and inline EVENT HANDLER attributes
// are governed by the same directive, so `onload=` on the font preload was
// blocked the moment that change landed. It is a declarative attribute now and
// this module binds it.
//
// Progressive: without JavaScript the font still loads via the <noscript>
// stylesheet in head.html. The newsletter form submits natively with
// target="_blank" rel="noopener noreferrer" and requires no JS.

import { mountFabricWidget } from "./fabric-widget.js";
import { watchErrors } from "./page-reports.js";

watchErrors();

// Promote the preloaded font stylesheet. The preload starts the fetch without
// blocking first paint; this swaps it to a real stylesheet as soon as the module
// runs, which is the same moment the old onload handler fired.
for (const link of document.querySelectorAll('link[rel="preload"][as="style"][data-promote-stylesheet]')) {
  link.rel = "stylesheet";
  link.removeAttribute("data-promote-stylesheet");
}

const SUBSCRIBED_KEY = "aifocus_subscribed";
const SUBSCRIBED_COOKIE_RE = /(?:^|;\s*)aifocus_subscribed=1(?:;|$)/;

function markSubscribed() {
  try {
    localStorage.setItem(SUBSCRIBED_KEY, "1");
  } catch {}
  document.documentElement.dataset.subscribed = "1";
}

function syncAccountSubscribed(subscribed) {
  fetch("/api/account", {
    method: "PATCH",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ newsletterSubscribed: subscribed }),
  }).catch(() => {
    // Best-effort sync for signed-in readers; ignore anonymous/offline failures.
  });
}

// Mirror the server-issued aifocus_subscribed cookie into localStorage.
if (SUBSCRIBED_COOKIE_RE.test(document.cookie)) {
  markSubscribed();
}

// Persist subscription when returning from Buttondown's confirmation redirect
// (https://aifoc.us/?subscribed=1) and clean the query parameter.
const params = new URLSearchParams(window.location.search);
if (params.get("subscribed") === "1") {
  markSubscribed();
  syncAccountSubscribed(true);
  params.delete("subscribed");
  const nextSearch = params.toString();
  const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
  window.history.replaceState(null, "", nextUrl);
}

// Mark subscribed when any newsletter form is submitted; replace the submitted
// box on this page with a brief confirmation while hiding all other boxes.
for (const form of document.querySelectorAll("form.embeddable-buttondown-form")) {
  form.addEventListener("submit", () => {
    markSubscribed();
    syncAccountSubscribed(true);
    const container = form.closest(".subscribe-callout, .subscribe-strip, .nav-subscribe-popover");
    if (!container) return;
    container.dataset.subscribeThanks = "1";
    const msg = document.createElement("p");
    msg.className = "subscribe-thanks";
    msg.setAttribute("role", "status");
    msg.textContent = "Check your inbox (and the new tab) to confirm your subscription — we won't show this prompt again.";
    const badge = container.querySelector(".subscribe-callout-badge");
    if (badge) {
      container.replaceChildren(badge, msg);
    } else {
      container.replaceChildren(msg);
    }
  });
}

// Let existing subscribers dismiss the prompt in one click.
for (const btn of document.querySelectorAll("[data-dismiss-subscribe]")) {
  btn.addEventListener("click", () => {
    const pop = btn.closest("#nav-subscribe-popover");
    if (pop) {
      pop.hidePopover?.();
      pop.classList.remove("is-open");
    }
    markSubscribed();
    syncAccountSubscribed(true);
  });
}

// TODO(baseline/popover): Remove manual toggle fallback for popovertarget.
if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
  const trigger = document.querySelector('button[popovertarget="nav-subscribe-popover"]');
  const pop = document.getElementById("nav-subscribe-popover");
  if (trigger && pop) {
    trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      pop.classList.toggle("is-open");
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") pop.classList.remove("is-open");
    });
    document.addEventListener("click", (event) => {
      if (!pop.contains(event.target) && event.target !== trigger) {
        pop.classList.remove("is-open");
      }
    });
  }
}

mountFabricWidget();
