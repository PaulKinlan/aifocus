// /browser-changes/<week>/: share one entry, and open the collapsed list around a
// shared entry. Without this script each Share link is still a permalink.

function revealTarget() {
  const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
  if (!target) return;
  let opened = false;
  for (let d = target.parentElement?.closest("details"); d; d = d.parentElement?.closest("details")) {
    if (!d.open) { d.open = true; opened = true; }
  }
  if (opened) target.scrollIntoView();
}

function announce(link, text) {
  let note = link.nextElementSibling;
  if (!note) {
    note = document.createElement("span");
    note.className = "bc-shared";
    note.setAttribute("role", "status");
    link.after(note);
  }
  note.textContent = text;
  setTimeout(() => { note.textContent = ""; }, 2000);
}

document.addEventListener("click", async (event) => {
  const link = event.target.closest?.(".bc-share");
  // Leave open-in-new-tab and similar clicks to the browser.
  if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const data = { title: link.dataset.shareTitle, text: link.dataset.shareTitle, url: link.href };
  if (navigator.share && (!navigator.canShare || navigator.canShare(data))) {
    event.preventDefault();
    try {
      await navigator.share(data);
      return;
    } catch (error) {
      if (error.name === "AbortError") return; // the person closed the share sheet
    }
  }
  if (!navigator.clipboard?.writeText) { location.hash = link.hash; return; }
  event.preventDefault();
  try {
    await navigator.clipboard.writeText(link.href);
    announce(link, "Link copied");
  } catch {
    location.hash = link.hash;
  }
});

window.addEventListener("hashchange", revealTarget);
revealTarget();
