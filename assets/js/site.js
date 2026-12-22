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

// Promote the preloaded font stylesheet. The preload starts the fetch without
// blocking first paint; this swaps it to a real stylesheet as soon as the module
// runs, which is the same moment the old onload handler fired.
for (const link of document.querySelectorAll('link[rel="preload"][as="style"][data-promote-stylesheet]')) {
  link.rel = "stylesheet";
  link.removeAttribute("data-promote-stylesheet");
}
